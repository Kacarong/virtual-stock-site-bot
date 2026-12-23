"""DB 시세(prices)에 저장할 시각 결정.

Price.ts는 '언제 저장했나'가 아니라 '언제의 실시간 시세인가'로 쓰인다 (체결 후 보유 평가, 종목 화면).
Stooq·yfinance 값은 종가이거나 지연 시세라("delayed": True) 현재 시각을 붙이면 안 된다.
"""
from __future__ import annotations

from datetime import datetime, timedelta

from ..models import Price

# 지연 시세의 시각. 어떤 기준으로도 최신이 아니다.
DELAYED_TS = datetime(2000, 1, 1)
# 이 시간 안에 받은 실시간 시세는 지연 시세로 덮어쓰지 않는다
KEEP_LIVE = timedelta(minutes=10)


def price_ts(existing: Price | None, delayed: bool) -> datetime | None:
    """저장할 ts. None이면 기존 실시간 시세를 두고 저장하지 않는다."""
    now = datetime.utcnow()
    if not delayed:
        return now
    if existing and existing.ts > now - KEEP_LIVE:
        return None
    return DELAYED_TS
