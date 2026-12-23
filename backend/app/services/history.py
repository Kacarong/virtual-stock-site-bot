"""차트용 OHLC 히스토리.

소스 우선순위 (NAS에서 yfinance 자주 죽음):
- UPBIT: 공개 API /v1/candles/...                  (모든 interval 지원)
- KRX:   KIS API (일/분봉) → yfinance fallback
- US:    yfinance (1m/1h 가능) → Stooq (1d만)

지원 interval: 1m / 5m / 1h / 1d / 1w / 1mo / all

캐시: stale-while-revalidate (인터벌별 TTL).
"""
from __future__ import annotations

import asyncio
import math
import time
from datetime import date, datetime
from datetime import time as dtime
from typing import Literal
from zoneinfo import ZoneInfo

from loguru import logger

from . import krx_minutes as _krx_min
from .sources import kis as _kis
from .sources import stooq as _stooq
from .sources import toss as _toss
from .sources import upbit as _upbit

_KST = ZoneInfo("Asia/Seoul")

Interval = Literal["1m", "5m", "1h", "1d", "1w", "1mo", "all"]

# 캐시 fresh TTL (초): 인터벌별로 다름
_FRESH_TTL: dict[str, float] = {
    "1m": 30.0,
    "5m": 60.0,
    "1h": 300.0,
    "1d": 900.0,
    "1w": 3600.0,
    "1mo": 3600.0,
    "all": 3600.0,
}
# stale 한계 — 이 시간까지는 백그라운드 갱신하면서 즉시 반환
_STALE_TTL = 24 * 3600.0

# (market, code, interval) → (ts, rows)
_hist_cache: dict[tuple[str, str, str], tuple[float, list[dict]]] = {}
_hist_inflight: dict[tuple[str, str, str], asyncio.Task] = {}
# 히스토리(캔들 리스트)는 항목이 크므로 상한을 두고 오래된 것부터 제거
_MAX_HIST_CACHE = 800
# 국내 분봉 백필이 끝나기 전에 만든 임시 결과(yf+Toss 혼합)의 키 — 백필이 끝나면 바로 버린다
_hist_temp: set[tuple[str, str, str]] = set()


def _is_krx_minute(key: tuple[str, str, str]) -> bool:
    return key[0] == "KRX" and key[2] in ("1m", "5m", "1h")


def _store_hist(
    key: tuple[str, str, str], now: float, rows: list[dict], ready_before: bool = True
) -> None:
    """ready_before: 조회를 시작할 때 국내 분봉 백필이 끝나 있었는지. 조회 도중에 끝났으면
    rows는 백필 전 임시 결과일 수 있으므로 임시로 본다."""
    market, code, interval = key
    if _is_krx_minute(key) and not (ready_before and _krx_min.is_ready(code)):
        # 임시 결과 → 10초 뒤엔 다시 만들게 하고, 백필이 끝나면 get_history가 바로 버린다
        now -= _FRESH_TTL[interval] - 10
        _hist_temp.add(key)
    else:
        _hist_temp.discard(key)
    _hist_cache[key] = (now, rows)
    if len(_hist_cache) > _MAX_HIST_CACHE:
        overflow = len(_hist_cache) - _MAX_HIST_CACHE
        for k, _ in sorted(_hist_cache.items(), key=lambda kv: kv[1][0])[:overflow]:
            _hist_cache.pop(k, None)
            _hist_temp.discard(k)


def _aggregate(daily: list[dict], unit: str) -> list[dict]:
    """일봉 → 주봉('W') / 월봉('M') 집계."""
    from datetime import datetime as _dt

    groups: dict[str, dict] = {}
    keys: list[str] = []
    for c in daily:
        try:
            d = _dt.fromtimestamp(c["time"])
        except Exception:
            continue
        if unit == "W":
            iso = d.isocalendar()
            key = f"{iso[0]}-W{iso[1]:02d}"
        else:  # 'M'
            key = f"{d.year}-{d.month:02d}"
        if key not in groups:
            groups[key] = {
                "time": c["time"],
                "open": c["open"],
                "high": c["high"],
                "low": c["low"],
                "close": c["close"],
                "volume": c.get("volume", 0) or 0,
            }
            keys.append(key)
        else:
            g = groups[key]
            g["high"] = max(g["high"], c["high"])
            g["low"] = min(g["low"], c["low"])
            g["close"] = c["close"]
            g["volume"] = (g.get("volume", 0) or 0) + (c.get("volume", 0) or 0)
            g["time"] = c["time"]
    return [groups[k] for k in keys]


def _yf_symbol(market: str, code: str) -> str:
    if market == "KRX":
        return f"{code}.KS"
    return code.replace(".", "-")  # 미국 클래스주: 우리(Toss) BRK.B = 야후 BRK-B


async def _yf_history(market: str, code: str, period: str, interval: str) -> list[dict]:
    def _go() -> list[dict]:
        try:
            import yfinance as yf  # type: ignore

            t = yf.Ticker(_yf_symbol(market, code))
            df = t.history(period=period, interval=interval, auto_adjust=False)
            if df.empty and market == "KRX":  # 코스닥은 .KQ
                df = yf.Ticker(f"{code}.KQ").history(
                    period=period, interval=interval, auto_adjust=False
                )
            if df.empty:
                return []
            out: list[dict] = []
            for ts, row in df.iterrows():
                out.append(
                    {
                        "time": int(ts.timestamp()),
                        "open": float(row["Open"]),
                        "high": float(row["High"]),
                        "low": float(row["Low"]),
                        "close": float(row["Close"]),
                        "volume": float(row.get("Volume", 0) or 0),
                    }
                )
            return out
        except Exception as e:
            logger.warning("yf history failed {} {}: {}", market, code, e)
            return []

    return await asyncio.to_thread(_go)


def _upbit_normalize(rows: list[dict]) -> list[dict]:
    out = []
    for row in reversed(rows):
        try:
            ts_str = row.get("candle_date_time_utc") or row.get("candle_date_time_kst")
            if not ts_str:
                continue
            ts = int(datetime.fromisoformat(ts_str).timestamp())
            out.append(
                {
                    "time": ts,
                    "open": float(row["opening_price"]),
                    "high": float(row["high_price"]),
                    "low": float(row["low_price"]),
                    "close": float(row["trade_price"]),
                    "volume": float(row.get("candle_acc_trade_volume") or 0),
                }
            )
        except Exception:
            continue
    return out


async def _upbit_history(code: str, interval: Interval) -> list[dict]:
    # 주/월: Upbit 전용 엔드포인트
    if interval == "1w":
        rows = await _upbit.fetch_candles(code, unit="weeks", count=200)
        return _upbit_normalize(rows)
    if interval == "1mo":
        rows = await _upbit.fetch_candles(code, unit="months", count=200)
        return _upbit_normalize(rows)
    if interval == "all":
        rows = await _upbit.fetch_candles(code, unit="1d", count=200)
        return _upbit_normalize(rows)
    if interval == "1d":
        # 일봉은 한 번에 200개뿐이라 두 번 받아 1년 이상(52주 범위 계산용)을 채운다.
        rows = await _upbit.fetch_candles(code, unit="1d", count=200)
        if len(rows) >= 200:
            oldest = min(r["candle_date_time_utc"] for r in rows)
            older = await _upbit.fetch_candles(code, unit="1d", count=200, to=oldest)
            rows = rows + older
        out = _upbit_normalize(rows)
        dedup = {r["time"]: r for r in out}
        return [dedup[t] for t in sorted(dedup)]
    unit_map = {"1m": "1m", "5m": "5m", "1h": "60m", "1d": "1d"}
    unit = unit_map.get(interval, "1d")
    rows = await _upbit.fetch_candles(code, unit=unit, count=200)
    return _upbit_normalize(rows)


async def _race(*coros, min_good: int = 1) -> list[dict]:
    """여러 소스를 동시에 호출 → 충분히 긴 결과(len >= min_good)가 먼저 오면 즉시 반환.

    - min_good 이상 캔들을 준 첫 소스를 채택하고 나머지는 취소.
    - min_good 미만(예: 당일 1~2봉만 준 소스)만 도착하면 곧장 채택하지 않고
      다른 소스를 계속 기다린다. 모두 끝나면 그중 가장 긴 결과를 반환.
    - 이렇게 하면 "빠르지만 당일치만 주는" 소스가 전체 히스토리 소스를 이기지 못한다.
    실패/빈 결과는 무시. 모두 실패하면 [].
    """
    tasks = [asyncio.ensure_future(c) for c in coros]
    best: list[dict] = []
    try:
        while tasks:
            done, _pending = await asyncio.wait(
                tasks, return_when=asyncio.FIRST_COMPLETED
            )
            for d in done:
                tasks.remove(d)
                try:
                    rows = d.result()
                except Exception:
                    rows = []
                if rows and len(rows) >= min_good:
                    # 충분한 히스토리 → 나머지 취소하고 채택
                    for p in tasks:
                        p.cancel()
                    return rows
                if rows and len(rows) > len(best):
                    best = rows  # 짧은 결과는 일단 보관, 더 긴 게 없으면 사용
        return best
    finally:
        for t in tasks:
            if not t.done():
                t.cancel()


def _merge_recent(deep: list[dict], recent: list[dict]) -> list[dict]:
    """깊은(지연) 히스토리 + 최근(실시간) 캔들. 겹치는 구간은 최근 소스를 쓴다.

    깊은 쪽이 최근 쪽보다 짧으면(예: 코스닥 종목에 yf '.KS'가 하루 1봉씩만 주는 경우) 쓰지 않는다.
    """
    if not recent:
        return deep
    if len(deep) <= len(recent):
        return recent
    cut = min(r["time"] for r in recent)
    return [r for r in deep if r["time"] < cut] + recent


def _kst_day(t: int) -> date:
    return datetime.fromtimestamp(t, _KST).date()


def _merge_daily(deep: list[dict], recent: list[dict]) -> list[dict]:
    """국내 일봉: 깊은(KRX 단독) 히스토리 + Toss 일봉(통합). Toss가 있는 날짜부터는 Toss만 쓴다.
    Toss 봉 시각은 yf 일봉처럼 그날 00:00(KST)으로 맞춘다 (주/월봉 묶기·차트 날짜가 같은 기준이 되게)."""
    if not recent:
        return deep
    recent = [
        {**r, "time": int(datetime.combine(_kst_day(r["time"]), dtime(0), _KST).timestamp())}
        for r in recent
    ]
    first = _kst_day(recent[0]["time"])
    return [r for r in deep if _kst_day(r["time"]) < first] + recent


async def _krx_history(code: str, interval: Interval) -> list[dict]:
    # 주봉/월봉/전체: 일봉 받아서 집계
    if interval in ("1w", "1mo", "all"):
        deep, recent = await asyncio.gather(
            _race(
                _kis.fetch_daily_candles(code, count=200),
                _yf_history("KRX", code, "max" if interval == "all" else "5y", "1d"),
                min_good=250,  # 깊은 소스(yf 5y/max) 우선 — 주/월봉이 충분히 길게
            ),
            _toss.fetch_candles(code, "1d", count=200),
        )
        rows = _merge_daily(deep, recent)
        if not rows:
            return []
        if interval == "1w":
            return _aggregate(rows, "W")
        if interval == "1mo":
            return _aggregate(rows, "M")
        return rows  # all = 일봉 전체
    # 일봉: 깊은 히스토리(yf 2y, 실패 시 KIS 200)에 Toss 최근 200일을 날짜 기준으로 덮는다.
    # yf·KIS 일봉은 KRX 단독 가격이고 Toss는 넥스트레이드 포함 통합 가격이라, 덮지 않으면
    # 마지막 봉(오늘·어제)이 사이트 현재가(Toss)와 달라진다.
    if interval == "1d":
        deep, recent = await asyncio.gather(
            _race(
                _kis.fetch_daily_candles(code, count=200),
                _yf_history("KRX", code, "2y", "1d"),
                min_good=250,
            ),
            _toss.fetch_candles(code, "1d", count=200),
        )
        return _merge_daily(deep, recent)
    # 분봉(1분/5분/1시간): Toss 1분봉 저장소(krx_minutes)가 30일치를 다 받아 두면 그것만 쓴다.
    # yfinance는 ~20분 늦고 매일 15:00~15:30이 빠지며, 거래량이 KRX 단독이라 Toss(통합)보다
    # ~1.4배 작아 섞으면 이어지는 지점에서 거래량 막대가 튄다. 그래서 1시간봉도 30일치만 보여준다.
    # 백필이 끝나기 전(종목을 처음 연 뒤 10여 초)에만 yfinance 위에 Toss 최근 200분을 덮어 쓴다.
    recent, ready = await _krx_min.bars(code, interval)
    if ready:
        return recent
    if interval == "1m":
        deep = await _race(
            _kis.fetch_minute_candles(code, count=200),
            _yf_history("KRX", code, "7d", "1m"),
            min_good=400,
        )
    else:
        period, yf_interval = {"5m": ("1mo", "5m"), "1h": ("1y", "60m")}[interval]
        deep = await _yf_history("KRX", code, period, yf_interval)
    return _merge_recent(deep, recent)


async def _us_history(market: str, code: str, interval: Interval) -> list[dict]:
    # 주봉/월봉/전체: 일봉 받아서 집계
    if interval in ("1w", "1mo", "all"):
        rows = await _race(
            _kis.fetch_overseas_daily_candles(code, market, count=200),
            _stooq.fetch_history(code, count=2000),
            _yf_history(market, code, "max" if interval == "all" else "5y", "1d"),
            min_good=250,  # 깊은 소스(stooq/yf) 우선
        )
        if not rows:
            return []
        if interval == "1w":
            return _aggregate(rows, "W")
        if interval == "1mo":
            return _aggregate(rows, "M")
        return rows
    # 1d/1m: Toss(200 캡)보다 깊은 소스(stooq/yf 2y·7d)가 이기도록 min_good을 올림
    if interval == "1d":
        return await _race(
            _toss.fetch_candles(code, "1d", count=200),
            _kis.fetch_overseas_daily_candles(code, market, count=200),
            _stooq.fetch_history(code, count=500),
            _yf_history(market, code, "2y", "1d"),
            min_good=250,
        )
    if interval == "1m":
        return await _race(
            _toss.fetch_candles(code, "1m", count=200),
            _yf_history(market, code, "7d", "1m"),
            min_good=400,
        )
    period_map = {"1m": "7d", "5m": "1mo", "1h": "1y"}
    yf_interval = {"1m": "1m", "5m": "5m", "1h": "60m"}[interval]
    return await _yf_history(market, code, period_map[interval], yf_interval)


def _clean_rows(rows: list[dict]) -> list[dict]:
    """NaN/None OHLC 또는 time 누락된 캔들 제거 + 시간 오름차순."""
    def _ok(v) -> bool:
        if v is None:
            return False
        try:
            f = float(v)
        except Exception:
            return False
        return math.isfinite(f)

    out = []
    for r in rows:
        if not _ok(r.get("time")):
            continue
        if not (_ok(r.get("open")) and _ok(r.get("high")) and _ok(r.get("low")) and _ok(r.get("close"))):
            continue
        out.append(r)
    out.sort(key=lambda x: x["time"])
    # 시간 중복 제거 (마지막 값 채택)
    dedup: dict[int, dict] = {}
    for r in out:
        dedup[int(r["time"])] = r
    return list(dedup.values())


async def _fetch_history_uncached(
    market: str, code: str, interval: Interval
) -> list[dict]:
    if market == "UPBIT":
        rows = await _upbit_history(code, interval)
    elif market == "KRX":
        rows = await _krx_history(code, interval)
    elif market in ("NASDAQ", "NYSE", "AMEX"):
        rows = await _us_history(market, code, interval)
    else:
        rows = []
    return _clean_rows(rows)


def _spawn_hist_refresh(market: str, code: str, interval: Interval) -> None:
    key = (market, code, interval)
    t = _hist_inflight.get(key)
    if t and not t.done():
        return

    async def _runner():
        try:
            ready_before = _krx_min.is_ready(code)
            rows = await _fetch_history_uncached(market, code, interval)
            if rows:
                _store_hist(key, time.time(), rows, ready_before)
        except Exception as e:
            logger.warning("history refresh failed {} {} {}: {}", market, code, interval, e)
        finally:
            _hist_inflight.pop(key, None)

    try:
        _hist_inflight[key] = asyncio.create_task(_runner())
    except RuntimeError:
        pass


async def get_history(
    market: str, code: str, interval: Interval = "1d", *, max_wait: float = 2.5
) -> list[dict]:
    """차트 히스토리 — stale-while-revalidate 캐시.

    - fresh → 즉시 반환
    - stale → 즉시 반환 + 백그라운드 갱신
    - 없음  → 외부 호출 (max_wait 타임아웃)
    """
    market = market.upper()
    key = (market, code, interval)
    now = time.time()
    cached = _hist_cache.get(key)
    fresh_ttl = _FRESH_TTL.get(interval, 300.0)
    # 백필이 끝났는데 캐시가 그 전의 임시 결과면 내주지 않고 저장소에서 바로 다시 만든다
    # (타임아웃 때만 임시 결과로 대신한다)
    renew = cached and key in _hist_temp and _krx_min.is_ready(code)

    if cached and not renew and now - cached[0] < fresh_ttl:
        return cached[1]

    if cached and not renew and now - cached[0] < _STALE_TTL:
        _spawn_hist_refresh(market, code, interval)
        return cached[1]

    # 캐시 없음 → 외부 호출
    ready_before = _krx_min.is_ready(code)
    try:
        rows = await asyncio.wait_for(
            _fetch_history_uncached(market, code, interval), timeout=max_wait
        )
    except asyncio.TimeoutError:
        _spawn_hist_refresh(market, code, interval)
        return cached[1] if cached else []

    if rows:
        _store_hist(key, now, rows, ready_before)
    return rows or (cached[1] if cached else [])


# (market, code, interval) → (ts, rows) — 실시간 마지막 봉 조회용 짧은 캐시
_tail_cache: dict[tuple[str, str, str], tuple[float, list[dict]]] = {}


async def get_tail(market: str, code: str, interval: Interval) -> list[dict]:
    """마지막 봉 2개(직전 봉 + 진행 중인 봉) — 차트가 거래량까지 몇 초마다 갱신하도록.

    실시간 분봉을 싸게 다시 받을 수 있는 국내 분봉(Toss)과 코인(Upbit)만. 나머지는 [].
    """
    market = market.upper()
    if market == "KRX" and interval in ("1m", "5m", "1h"):
        rows, _ready = await _krx_min.bars(code, interval)
        return rows[-2:]
    if market == "UPBIT" and interval in ("1m", "5m", "1h", "1d"):
        key = (market, code, interval)
        hit = _tail_cache.get(key)
        if hit and time.time() - hit[0] < 2.0:
            return hit[1]
        unit = {"1m": "1m", "5m": "5m", "1h": "60m", "1d": "1d"}[interval]
        rows = _clean_rows(_upbit_normalize(await _upbit.fetch_candles(code, unit=unit, count=2)))
        if rows:
            _tail_cache[key] = (time.time(), rows)
        return rows
    return []
