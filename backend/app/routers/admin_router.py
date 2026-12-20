"""관리자 API.

웹 관리자 페이지 + Discord 봇 모두 동일 권한 정책 (.env의 ADMIN_DISCORD_IDS).
"""
from __future__ import annotations

from decimal import Decimal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from ..auth import admin_required
from ..db import get_db, lock_for_update, utc_iso
from ..models import CashLedger, Holding, Order, Trade, User

router = APIRouter(prefix="/admin", tags=["admin"])


class CashAdjust(BaseModel):
    currency: str  # KRW / USD
    amount: Decimal = Field(ge=Decimal("-1000000000000"), le=Decimal("1000000000000"))  # 양수=지급, 음수=차감 (±1조)
    memo: str | None = None


@router.get("/users")
def list_users(
    _admin: User = Depends(admin_required),
    db: Session = Depends(get_db),
) -> list[dict]:
    rows = db.query(User).order_by(User.created_at.desc()).all()
    return [
        {
            "id": u.id,
            "discord_id": u.discord_id,
            "username": u.username,
            "cash_krw": str(u.cash_krw),
            "cash_usd": str(u.cash_usd),
            "is_admin": u.is_admin,
            "created_at": utc_iso(u.created_at),
        }
        for u in rows
    ]


@router.post("/users/{user_id}/cash")
def adjust_cash(
    user_id: int,
    body: CashAdjust,
    admin: User = Depends(admin_required),
    db: Session = Depends(get_db),
) -> dict:
    lock_for_update(db, user_id)  # 체결기와 동시에 잔고를 바꿔도 덮어쓰지 않도록
    u = db.get(User, user_id)
    if not u:
        raise HTTPException(404, "user not found")
    if body.currency.upper() not in ("KRW", "USD"):
        raise HTTPException(400, "currency must be KRW or USD")

    if body.currency.upper() == "KRW":
        u.cash_krw = (u.cash_krw or Decimal("0")) + body.amount
        if u.cash_krw < 0:
            raise HTTPException(400, "would result in negative KRW")
    else:
        u.cash_usd = (u.cash_usd or Decimal("0")) + body.amount
        if u.cash_usd < 0:
            raise HTTPException(400, "would result in negative USD")

    db.add(
        CashLedger(
            user_id=user_id,
            currency=body.currency.upper(),
            amount=body.amount,
            reason="ADMIN",
            memo=body.memo or f"by {admin.username}",
        )
    )
    db.commit()
    return {"ok": True, "cash_krw": str(u.cash_krw), "cash_usd": str(u.cash_usd)}


@router.post("/users/{user_id}/reset")
def reset_user(
    user_id: int,
    admin: User = Depends(admin_required),
    db: Session = Depends(get_db),
) -> dict:
    """사용자 보유/주문 초기화하고 초기 자본금만 남김."""
    from ..config import settings

    lock_for_update(db, user_id)  # 체결기와 동시에 잔고를 바꿔도 덮어쓰지 않도록
    u = db.get(User, user_id)
    if not u:
        raise HTTPException(404, "user not found")
    order_ids = db.query(Order.id).filter(Order.user_id == user_id)
    # 일괄 delete는 ORM cascade를 타지 않으므로 체결 기록을 먼저 지운다 (주문 없는 체결이 남지 않게)
    db.query(Trade).filter(Trade.order_id.in_(order_ids)).delete(synchronize_session=False)
    db.query(Holding).filter(Holding.user_id == user_id).delete()
    db.query(Order).filter(Order.user_id == user_id).delete()
    initial = Decimal(settings.INITIAL_CASH_KRW)
    # 원장에는 실제 변동액만 남긴다 (원장 합계 = 잔고)
    deltas = {"KRW": initial - (u.cash_krw or Decimal("0")), "USD": -(u.cash_usd or Decimal("0"))}
    u.cash_krw = initial
    u.cash_usd = Decimal("0")
    for cur, amt in deltas.items():
        if amt:
            db.add(
                CashLedger(
                    user_id=user_id,
                    currency=cur,
                    amount=amt,
                    reason="ADMIN",
                    memo=f"reset by {admin.username}",
                )
            )
    db.commit()
    return {"ok": True}
