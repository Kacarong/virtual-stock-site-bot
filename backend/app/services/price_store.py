"""DB 시세(prices) 저장.

Price.ts는 '언제 저장했나'가 아니라 '언제의 실시간 시세인가'로 쓰인다 (체결 후 보유 평가, 종목 화면).
API와 worker가 같은 행을 쓰므로, 더 새로운 시세를 덮지 않는 조건은 읽고 비교하지 않고 SQL에 둔다.
"""
from __future__ import annotations

from datetime import datetime, timedelta
from decimal import Decimal

from sqlalchemy.dialects.sqlite import insert
from sqlalchemy.orm import Session

from ..models import Price

# 지연 시세의 시각. 어떤 기준으로도 최신이 아니다.
DELAYED_TS = datetime(2000, 1, 1)
# 이 시간 안에 받은 실시간 시세는 지연 시세로 덮어쓰지 않는다
KEEP_LIVE = timedelta(minutes=10)


def save_price(
    db: Session, symbol_id: int, price: Decimal, prev_close: Decimal | None, *, asof: datetime, delayed: bool
) -> None:
    """asof = 시세 조회를 시작한 시각(UTC). 그 뒤에 저장된 시세가 있으면 그대로 둔다.

    Stooq·yfinance 값은 종가이거나 지연 시세라(delayed) 옛 시각으로 저장하고, 최근 실시간 시세는 덮지 않는다.
    """
    ts, newest = (DELAYED_TS, datetime.utcnow() - KEEP_LIVE) if delayed else (asof, asof)
    stmt = insert(Price).values(symbol_id=symbol_id, price=price, prev_close=prev_close, ts=ts)
    db.execute(
        stmt.on_conflict_do_update(
            index_elements=[Price.symbol_id],
            set_={"price": stmt.excluded.price, "prev_close": stmt.excluded.prev_close, "ts": stmt.excluded.ts},
            where=Price.ts <= newest,
        )
    )
