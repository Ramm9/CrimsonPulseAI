"""
Feature Engineering Pipeline for CrimsonPulse ML Anomaly Detection.

Aggregates raw telemetry events into structured, configurable non-overlapping time windows,
extracting traffic, latency, error, and UTC temporal metrics while strictly excluding
OPTIONS preflight requests, negative/NaN latencies, invalid status codes, and PII.
"""
from typing import List, Dict, Any, Tuple, Optional
from datetime import datetime, timezone as dt_timezone
import math
import numpy as np
import pandas as pd
from apps.telemetry.models import TelemetryEvent
from apps.anomalies.ml.constants import (
    CORE_FEATURE_NAMES,
    FEATURE_SCHEMA_VERSION,
    FEATURE_SCHEMA_VERSION_V1,
    DEFAULT_WINDOW_MINUTES,
    get_feature_names_for_schema,
)


def _normalize_timestamp_utc(ts_val: Any) -> pd.Timestamp:
    ts = pd.Timestamp(ts_val)
    if ts.tzinfo is None:
        return ts.tz_localize('UTC')
    return ts.tz_convert('UTC')


def _extract_event_dict(ev: Any) -> Optional[Dict[str, Any]]:
    if isinstance(ev, dict):
        method = str(ev.get('method') or 'GET').upper()
        raw_rt = ev.get('response_time_ms')
        status = ev.get('status_code')
        ts = ev.get('timestamp')
        ep_key = ev.get('endpoint_id') or ev.get('normalized_path') or ''
        proj_id = ev.get('project_id')
        ev_id = ev.get('id')
    else:
        method = str(getattr(ev, 'method', 'GET') or 'GET').upper()
        raw_rt = getattr(ev, 'response_time_ms', None)
        status = getattr(ev, 'status_code', None)
        ts = getattr(ev, 'timestamp', None)
        ep_key = getattr(ev, 'endpoint_id', None) or getattr(ev, 'normalized_path', '') or ''
        proj_id = getattr(ev, 'project_id', None)
        ev_id = getattr(ev, 'id', None)

    if method == 'OPTIONS':
        return None
    if raw_rt is None:
        return None
    try:
        rt = float(raw_rt)
        sc = int(status)
    except (TypeError, ValueError):
        return None

    if not math.isfinite(rt) or rt < 0.0:
        return None
    if sc < 100 or sc > 599:
        return None
    if ts is None:
        return None

    return {
        'id': ev_id,
        'project_id': proj_id,
        'endpoint_key': str(ep_key),
        'method': method,
        'status_code': sc,
        'response_time_ms': rt,
        'timestamp': _normalize_timestamp_utc(ts),
    }


def extract_features_from_events(
    events: List[TelemetryEvent] | List[Dict[str, Any]] | pd.DataFrame,
    window_minutes: int = DEFAULT_WINDOW_MINUTES,
    exclude_preflight: bool = True,
    endpoint_scoped: bool = False,
    schema_version: str = FEATURE_SCHEMA_VERSION,
    baseline_avg_latency_ms: Optional[float] = None,
) -> Tuple[pd.DataFrame, List[Dict[str, Any]]]:
    """
    Transforms telemetry events (ORM instances, dicts, or DataFrame) into a normalized
    feature DataFrame and metadata manifest matching training/inference parity.

    Args:
        events: ORM events, `.values()` dicts, or prepared DataFrame.
        window_minutes: Tumbling window width in minutes (must be >= 1).
        exclude_preflight: Kept for API compatibility; OPTIONS requests are always excluded when True.
        endpoint_scoped: Group by `(window_start, endpoint_key)` when True.
        schema_version: Target feature schema ('v1.0' legacy or 'v2.0' canonical).
        baseline_avg_latency_ms: Optional fixed prior baseline (e.g. from trained model
            artifact during online inference) so single-window inference matches training.

    Returns:
        (features_df, window_metadata_list)
    """
    if window_minutes < 1:
        raise ValueError("window_minutes must be >= 1.")

    target_cols = get_feature_names_for_schema(schema_version)

    if isinstance(events, pd.DataFrame):
        df = events.copy()
        if not df.empty:
            if exclude_preflight and 'method' in df.columns:
                df = df[df['method'].astype(str).str.upper() != 'OPTIONS']
            df['response_time_ms'] = pd.to_numeric(df['response_time_ms'], errors='coerce')
            df['status_code'] = pd.to_numeric(df['status_code'], errors='coerce')
            df = df.dropna(subset=['response_time_ms', 'status_code', 'timestamp'])
            df = df[
                np.isfinite(df['response_time_ms'])
                & (df['response_time_ms'] >= 0.0)
                & (df['status_code'] >= 100)
                & (df['status_code'] <= 599)
            ]
            if 'endpoint_key' not in df.columns:
                df['endpoint_key'] = df['endpoint_id'].astype(str) if 'endpoint_id' in df.columns else ''
            df['timestamp'] = pd.to_datetime(df['timestamp'], utc=True)
    else:
        records = []
        for raw_ev in events:
            if not exclude_preflight:
                # Even if caller passes exclude_preflight=False, keep OPTIONS optional while filtering corrupt rows
                method_val = raw_ev.get('method') if isinstance(raw_ev, dict) else getattr(raw_ev, 'method', 'GET')
                if str(method_val).upper() == 'OPTIONS':
                    rt_val = raw_ev.get('response_time_ms') if isinstance(raw_ev, dict) else getattr(raw_ev, 'response_time_ms', 0.0)
                    sc_val = raw_ev.get('status_code') if isinstance(raw_ev, dict) else getattr(raw_ev, 'status_code', 200)
                    ts_val = raw_ev.get('timestamp') if isinstance(raw_ev, dict) else getattr(raw_ev, 'timestamp', None)
                    if ts_val is not None and rt_val is not None and float(rt_val) >= 0:
                        records.append({
                            'id': raw_ev.get('id') if isinstance(raw_ev, dict) else getattr(raw_ev, 'id', None),
                            'project_id': raw_ev.get('project_id') if isinstance(raw_ev, dict) else getattr(raw_ev, 'project_id', None),
                            'endpoint_key': str(raw_ev.get('endpoint_id') if isinstance(raw_ev, dict) else getattr(raw_ev, 'endpoint_id', '')),
                            'method': 'OPTIONS',
                            'status_code': int(sc_val),
                            'response_time_ms': float(rt_val),
                            'timestamp': _normalize_timestamp_utc(ts_val),
                        })
                    continue
            parsed = _extract_event_dict(raw_ev)
            if parsed is not None:
                records.append(parsed)

        if not records:
            return pd.DataFrame(columns=target_cols), []
        df = pd.DataFrame(records)

    if df.empty:
        return pd.DataFrame(columns=target_cols), []

    df = df.sort_values('timestamp').reset_index(drop=True)
    window_delta = pd.Timedelta(minutes=window_minutes)
    df['window_start'] = df['timestamp'].dt.floor(window_delta)

    group_cols = ['window_start']
    if endpoint_scoped and 'endpoint_key' in df.columns:
        group_cols.append('endpoint_key')

    windows_data = []
    metadata = []
    prev_request_count: Optional[int] = None
    prior_avg_latencies: List[float] = []

    for group_key, group_df in df.groupby(group_cols, sort=True):
        req_count = int(len(group_df))
        if req_count <= 0:
            continue

        if endpoint_scoped:
            w_start, ep_key = group_key if isinstance(group_key, tuple) else (group_key, None)
        else:
            w_start = group_key[0] if isinstance(group_key, tuple) else group_key
            ep_key = None

        req_per_min = req_count / float(window_minutes)
        unique_endpoints = int(group_df['endpoint_key'].nunique()) if 'endpoint_key' in group_df.columns else 1

        # Causal traffic deltas (only against strictly prior window; 0.0 for initial window)
        if prev_request_count is not None and prev_request_count > 0:
            traffic_growth = max(0.0, (req_count - prev_request_count) / float(prev_request_count))
            traffic_drop = max(0.0, (prev_request_count - req_count) / float(prev_request_count))
        else:
            traffic_growth = 0.0
            traffic_drop = 0.0
        prev_request_count = req_count

        # Latency distribution metrics
        latencies = group_df['response_time_ms'].to_numpy(dtype=float)
        min_lat = float(np.min(latencies))
        avg_lat = float(np.mean(latencies))
        med_lat = float(np.median(latencies))
        p25_lat = float(np.percentile(latencies, 25))
        p50_lat = float(np.percentile(latencies, 50))
        p75_lat = float(np.percentile(latencies, 75))
        p95_lat = float(np.percentile(latencies, 95))
        p99_lat = float(np.percentile(latencies, 99))
        max_lat = float(np.max(latencies))
        std_lat = float(np.std(latencies)) if len(latencies) > 1 else 0.0
        iqr_lat = max(0.0, p75_lat - p25_lat)

        # Causal baseline ratio: uses supplied model baseline OR strictly past windows (no future leakage)
        if baseline_avg_latency_ms is not None and baseline_avg_latency_ms > 0.0:
            ref_baseline = float(baseline_avg_latency_ms)
            lat_ratio = min(max(avg_lat / max(ref_baseline, 1.0), 0.01), 100.0)
        elif prior_avg_latencies:
            ref_baseline = float(np.mean(prior_avg_latencies))
            lat_ratio = min(max(avg_lat / max(ref_baseline, 1.0), 0.01), 100.0)
        else:
            lat_ratio = 1.0
        prior_avg_latencies.append(avg_lat)

        # Error counts & rates
        status_codes = group_df['status_code'].to_numpy(dtype=int)
        s2xx = int(np.sum((status_codes >= 200) & (status_codes < 300)))
        s4xx = int(np.sum((status_codes >= 400) & (status_codes < 500)))
        s5xx = int(np.sum(status_codes >= 500))

        client_err_rate = (s4xx / float(req_count)) * 100.0
        server_err_rate = (s5xx / float(req_count)) * 100.0
        overall_err_rate = ((s4xx + s5xx) / float(req_count)) * 100.0

        hour = int(w_start.hour)
        day_of_week = int(w_start.day_of_week)

        if schema_version == FEATURE_SCHEMA_VERSION_V1:
            row = {
                'request_count': float(req_count),
                'requests_per_minute': float(req_per_min),
                'traffic_growth_ratio': float(traffic_growth),
                'traffic_drop_ratio': float(traffic_drop),
                'avg_latency_ms': float(avg_lat),
                'median_latency_ms': float(med_lat),
                'p50_latency_ms': float(p50_lat),
                'p95_latency_ms': float(p95_lat),
                'p99_latency_ms': float(p99_lat),
                'max_latency_ms': float(max_lat),
                'latency_std_dev': float(std_lat),
                'latency_ratio_to_baseline': float(lat_ratio),
                'status_2xx_count': float(s2xx),
                'status_4xx_count': float(s4xx),
                'status_5xx_count': float(s5xx),
                'client_error_rate': float(client_err_rate),
                'server_error_rate': float(server_err_rate),
                'overall_error_rate': float(overall_err_rate),
                'hour_of_day': float(hour),
                'day_of_week': float(day_of_week),
            }
        else:
            row = {
                'request_count': float(req_count),
                'requests_per_minute': float(req_per_min),
                'unique_endpoint_count': float(unique_endpoints),
                'traffic_growth_ratio': float(traffic_growth),
                'traffic_drop_ratio': float(traffic_drop),
                'min_latency_ms': float(min_lat),
                'avg_latency_ms': float(avg_lat),
                'p50_latency_ms': float(p50_lat),
                'p95_latency_ms': float(p95_lat),
                'p99_latency_ms': float(p99_lat),
                'max_latency_ms': float(max_lat),
                'latency_std_dev': float(std_lat),
                'latency_iqr_ms': float(iqr_lat),
                'latency_ratio_to_baseline': float(lat_ratio),
                'status_2xx_count': float(s2xx),
                'status_4xx_count': float(s4xx),
                'status_5xx_count': float(s5xx),
                'client_error_rate': float(client_err_rate),
                'server_error_rate': float(server_err_rate),
                'overall_error_rate': float(overall_err_rate),
                'hour_of_day': float(hour),
                'day_of_week': float(day_of_week),
            }

        windows_data.append(row)
        metadata.append({
            'window_start': w_start.isoformat(),
            'window_end': (w_start + window_delta).isoformat(),
            'window_minutes': window_minutes,
            'endpoint_id': ep_key,
            'request_count': req_count,
            'unique_endpoints': unique_endpoints,
            'schema_version': schema_version,
        })

    features_df = pd.DataFrame(windows_data, columns=target_cols)
    features_df = validate_and_clean_feature_matrix(features_df, feature_names=target_cols)
    return features_df, metadata


def validate_and_clean_feature_matrix(
    df: pd.DataFrame,
    feature_names: Optional[List[str]] = None,
) -> pd.DataFrame:
    """
    Ensures feature matrix adheres strictly to ordered canonical feature names,
    casts numerical dtypes safely, and replaces NaNs/Infs with stable 0.0 values.
    """
    expected = list(feature_names) if feature_names else list(CORE_FEATURE_NAMES)
    clean_df = df.copy()
    for col in expected:
        if col not in clean_df.columns:
            clean_df[col] = 0.0

    clean_df = clean_df[expected].astype(float)
    clean_df = clean_df.replace([np.inf, -np.inf], np.nan)
    clean_df = clean_df.fillna(0.0)
    return clean_df
