"""포트폴리오 / 자산 요약."""
from __future__ import annotations

from collections import defaultdict
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo
from decimal import Decimal
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from sqlalchemy import func as sa_func

from ..auth import current_user
from ..db import get_db, lock_for_update
from ..models import CashLedger, Holding, Order, Price, Symbol, Trade, User
from ..services.engine import orderable_cash
from ..services.fees import FX_SPREAD, fx_buy_usd, fx_sell_usd, quantize_money
from ..services.fx import get_usdkrw

router = APIRouter(prefix="/portfolio", tags=["portfolio"])


# --- 환전 ------------------------------------------------------------

class FxSwapBody(BaseModel):
    direction: Literal["KRW_TO_USD", "USD_TO_KRW"]
    amount: Decimal = Field(gt=0, le=Decimal("1000000000000"))  # 출금 통화 기준 금액 (1조 상한)


@router.post("/fx")
async def fx_swap(
    body: FxSwapBody,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict:
    """원화↔달러 환전. 스프레드 1% (실거래 엔진과 동일)."""
    rate = await get_usdkrw()
    amt = quantize_money(body.amount)
    # 잔고를 잠근 뒤 다시 읽는다: 그 사이 체결기가 바꾼 잔고를 옛 값으로 덮어쓰지 않도록
    lock_for_update(db, user.id)

    if body.direction == "KRW_TO_USD":
        if user.cash_krw < amt:
            raise HTTPException(400, "환전할 원화가 부족합니다.")
        recv_usd = fx_buy_usd(amt, rate)
        if recv_usd <= 0:
            raise HTTPException(400, "환전 금액이 너무 작습니다.")
        user.cash_krw = quantize_money(user.cash_krw - amt)
        user.cash_usd = quantize_money(user.cash_usd + recv_usd)
        db.add(CashLedger(user_id=user.id, currency="KRW", amount=-amt, reason="FX",
                          memo=f"환전 → USD {recv_usd}"))
        db.add(CashLedger(user_id=user.id, currency="USD", amount=recv_usd, reason="FX",
                          memo=f"환전 ← KRW {amt}"))
        db.commit()
        return {
            "direction": body.direction,
            "rate": str(rate),
            "spread": str(FX_SPREAD),
            "paid_krw": str(amt),
            "received_usd": str(recv_usd),
            "cash_krw": str(user.cash_krw),
            "cash_usd": str(user.cash_usd),
        }

    # USD_TO_KRW
    if user.cash_usd < amt:
        raise HTTPException(400, "환전할 달러가 부족합니다.")
    recv_krw = fx_sell_usd(amt, rate)
    if recv_krw <= 0:
        raise HTTPException(400, "환전 금액이 너무 작습니다.")
    user.cash_usd = quantize_money(user.cash_usd - amt)
    user.cash_krw = quantize_money(user.cash_krw + recv_krw)
    db.add(CashLedger(user_id=user.id, currency="USD", amount=-amt, reason="FX",
                      memo=f"환전 → KRW {recv_krw}"))
    db.add(CashLedger(user_id=user.id, currency="KRW", amount=recv_krw, reason="FX",
                      memo=f"환전 ← USD {amt}"))
    db.commit()
    return {
        "direction": body.direction,
        "rate": str(rate),
        "spread": str(FX_SPREAD),
        "paid_usd": str(amt),
        "received_krw": str(recv_krw),
        "cash_krw": str(user.cash_krw),
        "cash_usd": str(user.cash_usd),
    }


@router.get("/ranking")
async def ranking(
    _user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> list[dict]:
    """전 사용자 총자산 KRW 환산 랭킹.

    - Price DB(인터넷 끊기더라도 마지막 가격 유지)로 평가
    - 현금 + 평가금
    - 단일 join 쿼리로 N+1 제거 (사용자×보유 한 번에 페치)
    """
    rate = await get_usdkrw()
    users = db.query(User).all()

    # 한 번에 모든 보유종목 + Symbol + Price join
    rows = (
        db.query(Holding, Symbol, Price)
        .join(Symbol, Symbol.id == Holding.symbol_id)
        .outerjoin(Price, Price.symbol_id == Symbol.id)
        .filter(Holding.qty > 0)
        .all()
    )

    # user_id별로 평가금 합계 집계
    value_by_user: dict[int, Decimal] = defaultdict(lambda: Decimal("0"))
    for h, s, p in rows:
        cur_price = p.price if p else h.avg_cost
        v = cur_price * h.qty
        if s.currency == "USD":
            v = v * rate
        value_by_user[h.user_id] += v

    out: list[dict] = []
    for u in users:
        value_krw = value_by_user.get(u.id, Decimal("0"))
        cash_total = u.cash_krw + u.cash_usd * rate
        total = value_krw + cash_total
        out.append(
            {
                "user_id": u.id,
                "username": u.username,
                "avatar_url": u.avatar_url,
                "total_assets_krw": str(total),
                "cash_krw": str(cash_total),
                "holdings_krw": str(value_krw),
            }
        )
    out.sort(key=lambda x: Decimal(x["total_assets_krw"]), reverse=True)
    for i, row in enumerate(out, 1):
        row["rank"] = i
    return out


@router.get("/ranking/{user_id}")
async def ranking_detail(
    user_id: int,
    _user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict:
    """랭킹에서 특정 유저를 눌렀을 때 보여줄 상세: 보유 종목 + 종목별 평가/손익.

    (다른 유저의 포트폴리오를 열람하는 읽기 전용 — 로그인만 되어 있으면 가능)
    """
    target = db.get(User, user_id)
    if not target:
        raise HTTPException(404, "user not found")
    rate = await get_usdkrw()

    holdings = (
        db.query(Holding, Symbol, Price)
        .join(Symbol, Symbol.id == Holding.symbol_id)
        .outerjoin(Price, Price.symbol_id == Symbol.id)
        .filter(Holding.user_id == user_id, Holding.qty > 0)
        .all()
    )

    items = []
    total_value_krw = Decimal("0")
    total_cost_krw = Decimal("0")
    for h, s, p in holdings:
        cur_price = p.price if p else h.avg_cost
        value_native = cur_price * h.qty
        cost_native = h.avg_cost * h.qty
        pnl_native = value_native - cost_native
        pnl_pct = (pnl_native / cost_native * 100) if cost_native else Decimal("0")
        if s.currency == "USD":
            value_krw = value_native * rate
            pnl_krw = pnl_native * rate
        else:
            value_krw = value_native
            pnl_krw = pnl_native
        total_value_krw += value_krw
        total_cost_krw += (value_krw - pnl_krw)
        items.append(
            {
                "symbol_id": s.id,
                "code": s.code,
                "name": s.name,
                "market": s.market,
                "currency": s.currency,
                "qty": str(h.qty),
                "avg_cost": str(h.avg_cost),
                "price": str(cur_price),
                "value_krw": str(value_krw),
                "pnl_krw": str(pnl_krw),
                "pnl_pct": f"{pnl_pct:.2f}",
            }
        )

    # 평가금 큰 순으로
    items.sort(key=lambda x: Decimal(x["value_krw"]), reverse=True)
    total_pnl_krw = total_value_krw - total_cost_krw
    total_pnl_pct = (
        (total_pnl_krw / total_cost_krw * 100) if total_cost_krw else Decimal("0")
    )
    return {
        "user_id": target.id,
        "username": target.username,
        "avatar_url": target.avatar_url,
        "holdings_value_krw": str(total_value_krw),
        "holdings_pnl_krw": str(total_pnl_krw),
        "holdings_pnl_pct": f"{total_pnl_pct:.2f}",
        "holdings": items,
    }


@router.get("")
async def portfolio(
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict:
    rate = await get_usdkrw()  # 1 USD = ? KRW

    holdings = (
        db.query(Holding, Symbol, Price)
        .join(Symbol, Symbol.id == Holding.symbol_id)
        .outerjoin(Price, Price.symbol_id == Symbol.id)
        .filter(Holding.user_id == user.id, Holding.qty > 0)
        .all()
    )

    # 종목별 매도 대기 수량 합계 (전체 대기 주문 기준) — 판매 가능 수량 = 보유 − 매도 대기.
    # 주문 엔진의 매도 검증과 같은 기준이라 화면이 이 값을 그대로 쓴다.
    pending_sell = dict(
        db.query(Order.symbol_id, sa_func.coalesce(sa_func.sum(Order.qty), 0))
        .filter(Order.user_id == user.id, Order.side == "SELL", Order.status == "PENDING")
        .group_by(Order.symbol_id)
        .all()
    )

    items = []
    total_value_krw = Decimal("0")
    total_cost_krw = Decimal("0")
    # 시장별 평가/매수금 집계 (KRX / US / UPBIT)
    grp_value: dict[str, Decimal] = {"KRX": Decimal("0"), "US": Decimal("0"), "UPBIT": Decimal("0")}
    grp_cost: dict[str, Decimal] = {"KRX": Decimal("0"), "US": Decimal("0"), "UPBIT": Decimal("0")}
    def _group_of(mkt: str) -> str:
        if mkt in ("NASDAQ", "NYSE", "AMEX"):
            return "US"
        if mkt == "UPBIT":
            return "UPBIT"
        return "KRX"
    for h, s, p in holdings:
        cur_price = p.price if p else h.avg_cost
        value_native = cur_price * h.qty
        cost_native = h.avg_cost * h.qty
        pnl_native = value_native - cost_native
        pnl_pct = (pnl_native / cost_native * 100) if cost_native else Decimal("0")

        # KRW 환산
        if s.currency == "USD":
            value_krw = value_native * rate
            cost_krw = cost_native * rate
        else:
            value_krw = value_native
            cost_krw = cost_native

        total_value_krw += value_krw
        total_cost_krw += cost_krw
        g = _group_of(s.market)
        grp_value[g] += value_krw
        grp_cost[g] += cost_krw

        items.append(
            {
                "symbol_id": s.id,
                "code": s.code,
                "name": s.name,
                "market": s.market,
                "currency": s.currency,
                "qty": str(h.qty),
                "sellable_qty": str(max(Decimal("0"), h.qty - Decimal(str(pending_sell.get(s.id, 0))))),
                "avg_cost": str(h.avg_cost),
                "price": str(cur_price),
                "value": str(value_native),
                "value_krw": str(value_krw),
                "pnl": str(pnl_native),
                "pnl_pct": f"{pnl_pct:.2f}",
            }
        )

    # 현금
    cash_total_krw = user.cash_krw + user.cash_usd * rate
    total_assets_krw = total_value_krw + cash_total_krw
    total_pnl_krw = total_value_krw - total_cost_krw
    total_pnl_pct = (
        (total_pnl_krw / total_cost_krw * 100) if total_cost_krw else Decimal("0")
    )

    # 시장별 PnL
    by_market = {}
    for g in ("KRX", "US", "UPBIT"):
        v = grp_value[g]
        c = grp_cost[g]
        pnl = v - c
        pct = (pnl / c * 100) if c else Decimal("0")
        by_market[g] = {
            "value_krw": str(v),
            "cost_krw": str(c),
            "pnl_krw": str(pnl),
            "pnl_pct": f"{pct:.2f}",
        }

    orderable = orderable_cash(db, user, rate)

    return {
        "cash_krw": str(user.cash_krw),
        "cash_usd": str(user.cash_usd),
        # 대기 매수 예약분을 뺀 주문 가능 금액 (계산할 수 없으면 null)
        "orderable_krw": str(orderable[0]) if orderable else None,
        "orderable_usd": str(orderable[1]) if orderable else None,
        "usdkrw": str(rate),
        "holdings": items,
        "summary": {
            "total_value_krw": str(total_value_krw),  # 평가금
            "total_cost_krw": str(total_cost_krw),    # 매수금
            "total_pnl_krw": str(total_pnl_krw),
            "total_pnl_pct": f"{total_pnl_pct:.2f}",
            "total_assets_krw": str(total_assets_krw),
            "by_market": by_market,
        },
    }


# --- 실현손익 ---------------------------------------------------------

@router.get("/realized")
async def realized(
    period: str = Query("all", pattern="^(all|daily|monthly)$"),
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict:
    """매도 시점의 실현 손익 합계.

    각 사용자의 (BUY/SELL) 체결을 시간순으로 재생:
    - BUY: qty 누적 + 가중평균 단가 업데이트 (매수 수수료 포함 — 산 값 그대로 팔아도 수수료만큼 손실)
    - SELL: 실현 PnL = (체결가 - avg_cost) * qty - fee - tax
    - 매도 후 잔여 qty=0이면 avg_cost 리셋

    period=all: 단일 합계
    period=daily: 일별 버킷 (최근 365일)
    period=monthly: 월별 버킷
    """
    rate = await get_usdkrw()

    # 사용자 주문 + 체결 시간순 조회
    rows = (
        db.query(Trade, Order, Symbol)
        .join(Order, Order.id == Trade.order_id)
        .join(Symbol, Symbol.id == Order.symbol_id)
        .filter(Order.user_id == user.id)
        .order_by(Trade.executed_at.asc())
        .all()
    )

    # symbol_id → {qty, avg_cost}
    state: dict[int, dict] = defaultdict(lambda: {"qty": Decimal("0"), "avg": Decimal("0")})
    buckets: dict[str, Decimal] = defaultdict(lambda: Decimal("0"))
    total = Decimal("0")

    kst = ZoneInfo("Asia/Seoul")

    def bucket_key(dt: datetime) -> str:
        # executed_at은 naive UTC → 한국 날짜로 묶는다 (오전 9시 전 거래가 전날로 잡히던 문제)
        dt = dt.replace(tzinfo=timezone.utc).astimezone(kst)
        if period == "daily":
            return dt.strftime("%Y-%m-%d")
        if period == "monthly":
            return dt.strftime("%Y-%m")
        return "all"

    for t, o, s in rows:
        st = state[s.id]
        price = t.price
        qty = t.qty
        if o.side == "BUY":
            new_qty = st["qty"] + qty
            if new_qty > 0:
                st["avg"] = (st["avg"] * st["qty"] + price * qty + (t.fee or Decimal("0"))) / new_qty
            st["qty"] = new_qty
        else:  # SELL
            avg = st["avg"]
            pnl_native = (price - avg) * qty - (t.fee or Decimal("0")) - (t.tax or Decimal("0"))
            # KRW 환산 (USD는 현재 환율 사용 — 과거 환율 데이터 없음)
            pnl_krw = pnl_native * rate if s.currency == "USD" else pnl_native
            buckets[bucket_key(t.executed_at)] += pnl_krw
            total += pnl_krw
            st["qty"] -= qty
            if st["qty"] <= 0:
                st["qty"] = Decimal("0")
                st["avg"] = Decimal("0")

    if period == "all":
        return {"period": "all", "total_krw": str(total), "items": []}

    # 일별/월별 — 최근 결과 위로 정렬
    cutoff = None
    now_kst = datetime.now(kst)
    if period == "daily":
        cutoff = (now_kst - timedelta(days=365)).strftime("%Y-%m-%d")
    elif period == "monthly":
        cutoff = (now_kst - timedelta(days=365 * 3)).strftime("%Y-%m")

    items = [
        {"bucket": k, "realized_krw": str(v)}
        for k, v in sorted(buckets.items(), reverse=True)
        if cutoff is None or k >= cutoff
    ]
    return {"period": period, "total_krw": str(total), "items": items}
