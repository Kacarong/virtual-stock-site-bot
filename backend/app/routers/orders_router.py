"""주문 라우터."""
from __future__ import annotations

from datetime import datetime
from decimal import Decimal
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from ..auth import current_user
from ..db import get_db, utc_iso
from ..models import Order, Symbol, Trade, User
from ..services.engine import OrderError, cancel_order, place_order

router = APIRouter(prefix="/orders", tags=["orders"])


# 영문 OrderError 메시지 → 한글
_ERR_KO = {
    "insufficient holding": "매도 가능 수량이 부족합니다 (매도 대기 주문 수량 포함).",
    "insufficient cash": "잔액이 부족합니다.",
    "insufficient KRW for FX": "환전할 원화가 부족합니다.",
    "symbol not found": "종목을 찾을 수 없습니다.",
    "side must be BUY or SELL": "주문 방향이 잘못되었습니다.",
    "invalid order_type": "주문 유형이 잘못되었습니다.",
    "qty must be positive": "수량은 0보다 커야 합니다.",
    "qty must be whole shares": "주식은 1주 단위로 주문할 수 있습니다.",
    "limit_price required for LIMIT": "지정가 주문에는 가격이 필요합니다.",
    "scheduled_at required for SCHEDULED": "예약 시각이 필요합니다.",
    "order not found": "주문을 찾을 수 없습니다.",
    "order too large": "주문 수량이나 금액이 너무 큽니다.",
    "no price": "현재 시세를 받을 수 없어 주문할 수 없습니다. 잠시 후 다시 시도하세요.",
    "unknown reserve": "가격을 알 수 없는 대기 매수 주문이 있습니다. 그 주문을 취소한 뒤 다시 주문하세요.",
}


def _ko_error(e: Exception) -> str:
    msg = str(e)
    if msg.startswith("cannot cancel"):
        return "이미 체결되었거나 취소된 주문이라 취소할 수 없습니다."
    return _ERR_KO.get(msg, msg)


class OrderCreate(BaseModel):
    symbol_id: int
    side: Literal["BUY", "SELL"]
    order_type: Literal["MARKET", "LIMIT", "SCHEDULED"]
    qty: Decimal = Field(gt=0)
    limit_price: Decimal | None = None
    scheduled_at: datetime | None = None


def _serialize(o: Order, sym: Symbol | None) -> dict:
    return {
        "id": o.id,
        "symbol_id": o.symbol_id,
        "code": sym.code if sym else None,
        "name": sym.name if sym else None,
        "market": sym.market if sym else None,
        "side": o.side,
        "order_type": o.order_type,
        "qty": str(o.qty),
        "limit_price": str(o.limit_price) if o.limit_price else None,
        "scheduled_at": utc_iso(o.scheduled_at),
        "status": o.status,
        "filled_qty": str(o.filled_qty),
        "avg_fill_price": str(o.avg_fill_price) if o.avg_fill_price else None,
        "reject_reason": o.reject_reason,
        "created_at": utc_iso(o.created_at),
    }


@router.post("")
async def create(
    body: OrderCreate,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict:
    try:
        order = await place_order(
            db,
            user=user,
            symbol_id=body.symbol_id,
            side=body.side,
            order_type=body.order_type,
            qty=body.qty,
            limit_price=body.limit_price,
            scheduled_at=body.scheduled_at,
        )
    except OrderError as e:
        raise HTTPException(400, _ko_error(e))
    sym = db.get(Symbol, order.symbol_id)
    return _serialize(order, sym)


@router.get("")
def list_orders(
    status: str | None = None,
    limit: int = 50,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> list[dict]:
    q = db.query(Order).filter(Order.user_id == user.id)
    if status:
        q = q.filter(Order.status == status.upper())
    rows = q.order_by(Order.created_at.desc()).limit(limit).all()
    out = []
    for o in rows:
        sym = db.get(Symbol, o.symbol_id)
        out.append(_serialize(o, sym))
    return out


@router.delete("/{order_id}")
def cancel(
    order_id: int,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict:
    try:
        o = cancel_order(db, user=user, order_id=order_id)
    except OrderError as e:
        raise HTTPException(400, _ko_error(e))
    sym = db.get(Symbol, o.symbol_id)
    return _serialize(o, sym)


@router.get("/trades")
def list_trades(
    limit: int = 100,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> list[dict]:
    rows = (
        db.query(Trade, Order, Symbol)
        .join(Order, Order.id == Trade.order_id)
        .join(Symbol, Symbol.id == Order.symbol_id)
        .filter(Order.user_id == user.id)
        .order_by(Trade.executed_at.desc())
        .limit(limit)
        .all()
    )
    return [
        {
            "id": t.id,
            "order_id": t.order_id,
            "code": s.code,
            "name": s.name,
            "market": s.market,
            "side": o.side,
            "price": str(t.price),
            "qty": str(t.qty),
            "fee": str(t.fee),
            "tax": str(t.tax),
            "executed_at": utc_iso(t.executed_at),
        }
        for t, o, s in rows
    ]
