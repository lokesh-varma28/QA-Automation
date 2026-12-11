import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ApiRequestError,
  fetchApiHealth,
  getHealthEndpointUrl,
} from '../services/api.ts';
import type { ApiConnectionState } from '../types/qa.ts';

const AUTO_POLL_INTERVAL_MS = 30000;

export function useApiHealth(autoPollEnabled: boolean) {
  const [connection, setConnection] = useState<ApiConnectionState>(() => ({
    status: 'loading',
    endpointUrl: getHealthEndpointUrl(),
    data: null,
    errorMessage: null,
    httpStatus: null,
    latencyMs: null,
    lastCheckedAt: null,
  }));

  const abortControllerRef = useRef<AbortController | null>(null);

  const runHealthCheck = useCallback(async (showLoadingState: boolean) => {
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    if (showLoadingState) {
      setConnection((prev) => ({
        ...prev,
        status: 'loading',
        errorMessage: null,
      }));
    }

    try {
      const result = await fetchApiHealth(controller.signal);
      setConnection({
        status: 'connected',
        endpointUrl: result.endpointUrl,
        data: result.data,
        errorMessage: null,
        httpStatus: result.httpStatus,
        latencyMs: result.latencyMs,
        lastCheckedAt: new Date().toISOString(),
      });
      return result;
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        return null;
      }
      const message =
        error instanceof Error
          ? error.message
          : 'Unexpected error while checking API health.';
      const httpStatus =
        error instanceof ApiRequestError ? error.httpStatus : null;

      setConnection((prev) => ({
        ...prev,
        status: 'error',
        endpointUrl: getHealthEndpointUrl(),
        data: null,
        errorMessage: message,
        httpStatus,
        latencyMs: null,
        lastCheckedAt: new Date().toISOString(),
      }));
      return null;
    }
  }, []);

  const refresh = useCallback(() => {
    return runHealthCheck(true);
  }, [runHealthCheck]);

  useEffect(() => {
    const initialTimer = window.setTimeout(() => {
      void runHealthCheck(false);
    }, 0);

    return () => {
      window.clearTimeout(initialTimer);
      abortControllerRef.current?.abort();
    };
  }, [runHealthCheck]);

  useEffect(() => {
    if (!autoPollEnabled) {
      return;
    }
    const intervalId = window.setInterval(() => {
      void runHealthCheck(false);
    }, AUTO_POLL_INTERVAL_MS);

    return () => {
      window.clearInterval(intervalId);
    };
  }, [autoPollEnabled, runHealthCheck]);

  return {
    connection,
    refresh,
  };
}
