import { useEffect, useRef, useState } from "react";
import { cexCommand, errorText, type CexDirectionFilter, type CexPlotKind } from "./model";
import { plotCache, type PlotResult } from "./cache";

interface PlotRequest {
  key: string;
  id: string;
  kind: CexPlotKind;
  first: number;
  last: number;
  cycles?: string;
  direction?: CexDirectionFilter;
  ignoreRest?: boolean;
  baseCycle?: number;
  recordStart?: number;
  recordEnd?: number;
  preview: boolean;
}

export function useCexPlot(request: PlotRequest) {
  const [plot, setPlot] = useState<PlotResult>();
  const wanted = useRef<PlotRequest | null>(null);
  const running = useRef(false);

  useEffect(() => () => { wanted.current = null; }, []);

  useEffect(() => {
    const cached = !request.preview && plotCache.get(request.key);
    if (cached) {
      wanted.current = null;
      setPlot(cached);
      return;
    }
    wanted.current = request;
    if (running.current) return;
    running.current = true;

    async function draw() {
      try {
        let current = wanted.current;
        while (current) {
          const { key, ...payload } = current;
          const { kind, preview } = payload;
          try {
            const fetch = async () => ({
              ...await cexCommand<Pick<PlotResult, "series" | "retention" | "overlay" | "cycleRows">>("plot", payload),
              key, kind,
            });
            const result = await (preview ? fetch() : plotCache.load(payload.id, key, fetch));
            const next = wanted.current;
            if (next?.key === key || (preview && next?.preview && next.kind === kind)) {
              setPlot(result);
            }
          } catch (error) {
            if (!preview && wanted.current?.key === key) setPlot({ key, kind, series: [], error: errorText(error) });
          }
          // The native engine is serial. Skip drag positions that arrived while it was busy.
          current = wanted.current?.key === key ? null : wanted.current;
        }
      } finally {
        running.current = false;
      }
    }

    void draw();
  }, [request]);

  return plot;
}
