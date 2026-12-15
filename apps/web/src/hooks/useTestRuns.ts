import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiRequestError, fetchTestRuns } from '../services/api.ts';
import type { TestRun, TestRunListResponse } from '../types/qa.ts';

export interface TestRunsState {
  runs: TestRun[];
  total: number;
  status: 'loading' | 'success' | 'error';
  isRefreshing: boolean;
  errorMessage: string | null;
  httpStatus: number | null;
  lastFetchedAt: string | null;
}

interface RefreshOptions {
  background?: boolean;
}

export function useTestRuns() {
  const [state, setState] = useState<TestRunsState>({
    runs: [],
    total: 0,
    status: 'loading',
    isRefreshing: false,
    errorMessage: null,
    httpStatus: null,
    lastFetchedAt: null,
  });

  const abortControllerRef = useRef<AbortController | null>(null);
  const hasLoadedOnceRef = useRef(false);
  const requestInFlightRef = useRef(false);

  const refresh = useCallback(
    async (
      options: RefreshOptions = {},
    ): Promise<TestRunListResponse | null> => {
      if (options.background === true && requestInFlightRef.current) {
        return null;
      }

      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;
      requestInFlightRef.current = true;

      const useBackgroundLoading =
        options.background === true && hasLoadedOnceRef.current;

      setState((prev) => ({
        ...prev,
        status: useBackgroundLoading ? prev.status : 'loading',
        isRefreshing: useBackgroundLoading,
        errorMessage: useBackgroundLoading ? prev.errorMessage : null,
      }));

      try {
        const result = await fetchTestRuns({ signal: controller.signal });
        hasLoadedOnceRef.current = true;
        setState({
          runs: result.items,
          total: result.total,
          status: 'success',
          isRefreshing: false,
          errorMessage: null,
          httpStatus: 200,
          lastFetchedAt: new Date().toISOString(),
        });
        return result;
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') {
          return null;
        }
        const message =
          error instanceof Error
            ? error.message
            : 'Unable to fetch test runs from the NestJS API.';
        const httpStatus =
          error instanceof ApiRequestError ? error.httpStatus : null;

        setState((prev) => ({
          ...prev,
          status: 'error',
          isRefreshing: false,
          errorMessage: message,
          httpStatus,
        }));
        return null;
      } finally {
        if (abortControllerRef.current === controller) {
          requestInFlightRef.current = false;
          abortControllerRef.current = null;
        }
      }
    },
    [],
  );

  const upsertRun = useCallback((run: TestRun) => {
    hasLoadedOnceRef.current = true;
    setState((prev) => {
      const existingIndex = prev.runs.findIndex((item) => item.id === run.id);
      const nextRuns =
        existingIndex >= 0
          ? prev.runs.map((item, index) =>
              index === existingIndex ? run : item,
            )
          : [run, ...prev.runs];

      return {
        ...prev,
        runs: nextRuns,
        total: nextRuns.length,
        status: 'success',
        errorMessage: null,
      };
    });
  }, []);

  const hasActiveRuns = state.runs.some(
    (run) =>
      run.status === 'queued' ||
      run.status === 'planning' ||
      run.status === 'planned' ||
      run.status === 'running',
  );

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void refresh();
    }, 0);

    return () => {
      window.clearTimeout(timer);
      abortControllerRef.current?.abort();
    };
  }, [refresh]);

  useEffect(() => {
    if (!hasActiveRuns) {
      return;
    }

    const interval = window.setInterval(() => {
      void refresh({ background: true });
    }, 1500);

    return () => {
      window.clearInterval(interval);
    };
  }, [hasActiveRuns, refresh]);

  return {
    ...state,
    refresh,
    upsertRun,
  };
}
