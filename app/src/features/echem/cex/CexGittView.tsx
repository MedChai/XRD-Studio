import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, HelpCircle, RefreshCw, Save, SlidersHorizontal } from "lucide-react";
import { Button, Segmented } from "../../../components/controls";
import { COMPARE_COLORS } from "../../../services/engine";
import { exportCexGittTable } from "../../../services/exports";
import { useUiStore } from "../../../stores";
import { beginLoadingToast } from "../../../stores/loadingToast";
import { useHubStore } from "../../hub/store";
import {
  EcLineChart,
  type EcChartExportActions,
  type EcChartMode,
  type EcSeries,
} from "../EcLineChart";
import { EcInspectorDrawer } from "../EcInspectorDrawer";
import type { EcExportCapabilities } from "../EcUnifiedExportMenu";
import { parseAxisRange } from "../../plot/axisBounds";
import { keepOpen, refreshSources, samePath } from "../tabs";
import { sampleCategoricalStyle } from "./palettes";
import { SplitGittChart } from "./SplitGittChart";
import { gittAxes, gittConfigKey, gittExportSnapshot, gittFigureMetadata, type XAxisKind } from "./gittConsistency";
import { suggestShortSampleName } from "./vqMetrics";
import { useEcWorkspaceStore, useViewPlotStyle } from "./workspaceStore";
import {
  DEFAULT_GITT_PRESETS,
  DEFAULT_GITT_SETTINGS,
  areaFromDiameterMm,
  autoScaleExponent,
  cycleSegmentLabel,
  defaultSegmentSelection,
  detectCexGitt,
  estimateLCharUm,
  fetchGittPulseDetail,
  firstCompleteCycleSelection,
  fitCexGitt,
  formatLogTick,
  formatNum,
  formatPower10,
  formatSci,
  groupGittSegments,
  type GittDetectResult,
  type GittDirection,
  type GittFitResult,
  type GittFittedSegment,
  type GittGeometryMode,
  type GittMethod,
  type GittPulse,
  type GittPulseDetail,
  type GittSettings,
  type GittSourceRun,
} from "./gitt";
import { errorText, type CexDocument } from "./model";

type GittTab = "diffusion" | "resistance" | "pulse" | "table";
type PlotLayout = "split" | "overlay";
type DiffYScale = "log" | "linear" | "log10";
type ResistMetric = "rir" | "overpotential" | "drift" | "qocv";

interface PulseRef {
  docId: string;
  docName: string;
  segmentId: string;
  segmentLabel: string;
  step: number;
}

const GEOMETRY_HINTS: Record<GittGeometryMode, string> = {
  area: "论文中最常用的宏观电极面积式：D = (4/πτ)·(mB·VM / (MB·S))²·(ΔEs/ΔEt)²。默认 13 mm 扣电极片面积。",
  sphere: "球形扩散模型：D = (4/9πτ)·Rs²·(ΔEs/ΔEt)²。适合已知单晶或二次球平均半径 Rs（SEM 测得）的场合。",
  length: "平板特征长度模型：D = (4/πτ)·L²·(ΔEs/ΔEt)²。直接输入有效扩散长度 L（μm）。",
};

function parsePositive(text: string | undefined): number | null {
  if (!text?.trim()) return null;
  const val = Number(text);
  return Number.isFinite(val) && val > 0 ? val : null;
}

function overlaySeriesTitle(docName: string, seg: GittFittedSegment, multiDoc: boolean): string {
  const label = cycleSegmentLabel(seg);
  return multiDoc ? `${docName} · ${label}` : label;
}

/** 左右分栏模式下的共享图例名：同一文件同一圈在左充、右放共用一个名称与颜色。 */
function splitGroupKey(docId: string, seg: GittFittedSegment): string {
  const cyc = seg.cycleSpan?.[0] ?? seg.index;
  return `${docId}:c${cyc}`;
}

function splitSeriesTitle(
  docName: string,
  seg: GittFittedSegment,
  multiDoc: boolean,
  multiCycleInDoc: boolean,
): string {
  const cycText = seg.cycleSpan ? `第 ${seg.cycleSpan[0]} 圈` : `第 ${seg.index} 段`;
  if (multiDoc && multiCycleInDoc) return `${docName} · ${cycText}`;
  if (multiDoc) return docName;
  return cycText;
}

export function CexGittView({
  primary,
  docs,
  active = true,
  onExportCapabilities,
  onEditMass,
  onOpenWorkInfo,
}: {
  primary: CexDocument;
  docs: CexDocument[];
  active?: boolean;
  onExportCapabilities?: (caps: EcExportCapabilities) => void;
  onEditMass?: (doc: CexDocument) => void;
  onOpenWorkInfo?: (doc: CexDocument) => void;
}) {
  const notify = useUiStore((s) => s.showToast);
  const hubSamples = useHubStore((s) => s.samples);
  const hubEcLinks = useHubStore((s) => s.ecLinks);
  const storeCheckedIds = useEcWorkspaceStore((s) => s.checkedIds);
  const aliases = useEcWorkspaceStore((s) => s.aliases);
  const colorOverrides = useEcWorkspaceStore((s) => s.colorOverrides);
  const paperViewMode = useEcWorkspaceStore((s) => s.paperViewMode);
  const [plotStyle] = useViewPlotStyle("gitt");
  const toggleInspector = useEcWorkspaceStore((s) => s.toggleInspector);
  const openInspectorForAxis = useEcWorkspaceStore((s) => s.openInspectorForAxis);
  const setSidebarTab = useEcWorkspaceStore((s) => s.setSidebarTab);
  const setRenameTargetId = useEcWorkspaceStore((s) => s.setRenameTargetId);
  const exportActionsRef = useRef<EcChartExportActions | null>(null);

  const [detections, setDetections] = useState<Record<string, GittDetectResult>>({});
  const [detectErrors, setDetectErrors] = useState<Record<string, string>>({});
  const [selectedSegments, setSelectedSegments] = useState<Record<string, string[]>>({});
  const [massOverrides, setMassOverrides] = useState<Record<string, string>>({});

  const [settings, setSettings] = useState<GittSettings>(DEFAULT_GITT_SETTINGS);
  const [diameterDraft, setDiameterDraft] = useState(String(DEFAULT_GITT_SETTINGS.diameterMm ?? 13));
  const [areaDraft, setAreaDraft] = useState(DEFAULT_GITT_SETTINGS.areaCm2.toFixed(4));
  const [appliedKey, setAppliedKey] = useState("");
  const [runs, setRuns] = useState<GittSourceRun[]>([]);
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);

  const [tab, setTab] = useState<GittTab>("diffusion");
  const [plotLayout, setPlotLayout] = useState<PlotLayout>("split");
  const [xKind, setXKind] = useState<XAxisKind>("voltage");
  const [diffYScale, setDiffYScale] = useState<DiffYScale>("log10");
  const [inverseDischargeX, setInverseDischargeX] = useState(true);
  const [resistMetric, setResistMetric] = useState<ResistMetric>("rir");
  const [dirFilter, setDirFilter] = useState<GittDirection | "both">("both");
  const [chartMode, setChartMode] = useState<EcChartMode>("lineAndPoints");
  const [showQocv, setShowQocv] = useState(false);
  const [showFiltered, setShowFiltered] = useState(false);
  const [axisDrafts, setAxisDrafts] = useState<Record<XAxisKind | "specificCapacity", { min: string; max: string }>>({
    voltage: { min: "", max: "" },
    capacity: { min: "", max: "" },
    specificCapacity: { min: "", max: "" },
    soc: { min: "", max: "" },
  });

  const [activePulse, setActivePulse] = useState<PulseRef | null>(null);
  const [pulseDetail, setPulseDetail] = useState<GittPulseDetail | null>(null);
  const [pulseLoading, setPulseLoading] = useState(false);
  const pulseReqRef = useRef(0);
  const restoredPrimaryRef = useRef<string>("");

  const byId = useMemo(() => new Map(docs.map((doc) => [doc.id, doc])), [docs]);
  const docIndexMap = useMemo(() => new Map(docs.map((doc, idx) => [doc.id, idx])), [docs]);
  const hubSampleNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const doc of docs) {
      const link = hubEcLinks.find(
        (l) =>
          (doc.sha256 && (l.digest === doc.sha256 || l.currentDigest === doc.sha256))
          || (l.currentPath && samePath(l.currentPath, doc.path)),
      );
      if (link) {
        const sample = hubSamples.find((s) => s.id === link.sampleId);
        if (sample?.name) map.set(doc.id, sample.name);
      }
    }
    return map;
  }, [docs, hubEcLinks, hubSamples]);
  const displayNameOf = useCallback(
    (doc: CexDocument) => aliases[doc.id]?.trim() || suggestShortSampleName(doc, hubSampleNameById.get(doc.id)),
    [aliases, hubSampleNameById],
  );
  const colorOfDoc = useCallback(
    (docId: string, fallbackIdx = 0) => {
      const override = colorOverrides[docId];
      if (override) return override;
      const idx = docIndexMap.get(docId) ?? fallbackIdx;
      return sampleCategoricalStyle(plotStyle.categoricalPalette, idx).color;
    },
    [colorOverrides, docIndexMap, plotStyle.categoricalPalette],
  );
  const fitting = useRef<string[] | null>(null);
  useEffect(() => () => { fitting.current = null; }, []);
  useEffect(() => {
    const open = new Set(byId.keys());
    if (fitting.current?.some((id) => !open.has(id))) {
      fitting.current = null;
      setBusy(false);
    }
    setDetections((prev) => keepOpen(prev, open));
    setDetectErrors((prev) => keepOpen(prev, open));
    setSelectedSegments((prev) => keepOpen(prev, open));
    setMassOverrides((prev) => keepOpen(prev, open));
    setActivePulse((prev) => prev && open.has(prev.docId) ? prev : null);
  }, [byId]);
  const refreshed = refreshSources(runs, byId);
  const liveRuns = refreshed === runs ? runs : refreshed.filter(({ doc }) => {
    const previous = runs.find((r) => r.doc.id === doc.id)?.doc;
    return previous?.sha256 === doc.sha256 && previous?.massMg === doc.massMg;
  });
  if (liveRuns !== runs) {
    setRuns(liveRuns);
    if (liveRuns.length !== runs.length) setAppliedKey(liveRuns.length ? "stale" : "");
  }

  const activeDocs = useMemo(() => {
    const checkedSet = new Set(storeCheckedIds);
    const checked = docs.filter((d) => checkedSet.has(d.id));
    return checked.length > 0 ? checked : [primary];
  }, [docs, storeCheckedIds, primary]);

  // Auto-detect GITT structure for checked docs
  useEffect(() => {
    let cancelled = false;
    const missing = activeDocs.filter((d) => !detections[d.id] && !detectErrors[d.id]);
    if (!missing.length) return;
    void (async () => {
      const loading = beginLoadingToast(
        "正在识别 GITT 脉冲结构…",
        missing.length > 1 ? `1/${missing.length} · ${missing[0].filename}` : missing[0].filename,
      );
      try {
        for (let i = 0; i < missing.length; i++) {
          const doc = missing[i];
          if (i > 0) {
            loading.update({ subtitle: `${i + 1}/${missing.length} · ${doc.filename}` });
          }
          try {
            const detected = await detectCexGitt(doc.id);
            if (cancelled) return;
            const initialSegs = defaultSegmentSelection(detected);
            setDetections((prev) => ({ ...prev, [doc.id]: detected }));
            setSelectedSegments((prev) => (prev[doc.id] ? prev : { ...prev, [doc.id]: initialSegs }));
            if (doc.id === primary.id && detected.saved && restoredPrimaryRef.current !== doc.id) {
              restoredPrimaryRef.current = doc.id;
              const savedParams = detected.saved.params;
              const merged: GittSettings = {
                ...DEFAULT_GITT_SETTINGS,
                ...(savedParams?.settings ?? {}),
              };
              setSettings(merged);
              setDiameterDraft(merged.diameterMm != null ? String(merged.diameterMm) : "");
              setAreaDraft(merged.areaCm2.toFixed(4));
              if (savedParams?.massOverrideMg != null) {
                setMassOverrides((prev) => ({ ...prev, [doc.id]: String(savedParams.massOverrideMg) }));
              }
              if (!detected.saved.result) continue;
              setRuns([{ doc, result: detected.saved.result }]);
              setAppliedKey(gittConfigKey(
                merged, [doc], { [doc.id]: initialSegs },
                { [doc.id]: String(savedParams.massOverrideMg ?? "") },
              ));
            }
          } catch (err) {
            if (cancelled) return;
            setDetectErrors((prev) => ({ ...prev, [doc.id]: errorText(err) }));
          }
        }
      } finally {
        loading.finish();
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeDocs, detections, detectErrors, primary.id]);

  const currentConfigKey = useMemo(
    () => gittConfigKey(settings, activeDocs, selectedSegments, massOverrides),
    [settings, activeDocs, selectedSegments, massOverrides],
  );

  const invalidGeometry = settings.geometryMode === "area" && (
    parsePositive(areaDraft) == null || (settings.diameterMm != null && parsePositive(diameterDraft) == null)
  );
  const stale = runs.length > 0 && (invalidGeometry || appliedKey !== currentConfigKey);
  const exportSnapshot = useMemo(() => gittExportSnapshot(runs, stale, busy), [runs, stale, busy]);

  const canRun = useMemo(() => !invalidGeometry && activeDocs.some((d) => {
    const det = detections[d.id];
    const segs = selectedSegments[d.id] ?? [];
    return det?.detected && segs.length > 0;
  }), [invalidGeometry, activeDocs, detections, selectedSegments]);

  const runFit = useCallback(async (save = true) => {
    if (!canRun) return;
    const request = activeDocs.map((doc) => doc.id);
    fitting.current = request;
    const loading = beginLoadingToast(
      "正在拟合 GITT 扩散系数…",
      activeDocs.length > 1 ? `${activeDocs.length} 个文件` : activeDocs[0]?.filename,
    );
    setBusy(true);
    try {
      const nextRuns: GittSourceRun[] = [];
      let savedCount = 0;
      for (const doc of activeDocs) {
        const det = detections[doc.id];
        const segs = selectedSegments[doc.id] ?? [];
        if (!det?.detected || !segs.length) continue;
        loading.update({ subtitle: doc.filename });
        const massOverride = parsePositive(massOverrides[doc.id]);
        const fitted = await fitCexGitt(doc.id, settings, segs, massOverride, save);
        if (fitting.current !== request) return;
        if (fitted.saved) savedCount += 1;
        nextRuns.push({ doc, result: fitted });
      }
      setRuns(nextRuns);
      setAppliedKey(currentConfigKey);
      if (nextRuns.length) {
        const firstSeg = nextRuns[0].result.segments[0];
        const firstValid = firstSeg?.pulses.find((p) => p.valid) ?? firstSeg?.pulses[0];
        if (firstSeg && firstValid) {
          setActivePulse((prev) => prev ?? {
            docId: nextRuns[0].doc.id,
            docName: nextRuns[0].doc.name,
            segmentId: firstSeg.id,
            segmentLabel: cycleSegmentLabel(firstSeg),
            step: firstValid.step,
          });
        }
      }
      if (savedCount > 0) {
        notify("success", `GITT 拟合完成，已保存 ${savedCount} 份至样品库`);
      }
    } catch (err) {
      if (fitting.current === request) notify("error", errorText(err));
    } finally {
      loading.finish();
      if (fitting.current === request) {
        fitting.current = null;
        setBusy(false);
      }
    }
  }, [canRun, activeDocs, detections, selectedSegments, massOverrides, settings, currentConfigKey, notify]);

  const autoRanRef = useRef<string>("");
  useEffect(() => {
    const det = detections[primary.id];
    const segs = selectedSegments[primary.id];
    if (!det || !det.detected || !segs?.length) return;
    if (!canRun || det.saved?.result || autoRanRef.current === primary.id || runs.length > 0) return;
    autoRanRef.current = primary.id;
    void runFit(true);
  }, [detections, selectedSegments, primary.id, runs.length, runFit, canRun]);

  const pulseFit = runs.find((run) => run.doc.id === activePulse?.docId)?.result;
  useEffect(() => {
    const req = ++pulseReqRef.current;
    setPulseDetail(null);
    if (!activePulse || !pulseFit) {
      setPulseLoading(false);
      return;
    }
    setPulseLoading(true);
    const pulseMass = pulseFit.massSource === "manual" ? pulseFit.massMg : null;
    void fetchGittPulseDetail(activePulse.docId, activePulse.step, pulseFit.settings, pulseMass)
      .then((detail) => {
        if (req === pulseReqRef.current) setPulseDetail(detail);
      })
      .catch((err) => {
        if (req === pulseReqRef.current) {
          setPulseDetail(null);
          notify("error", errorText(err));
        }
      })
      .finally(() => {
        if (req === pulseReqRef.current) setPulseLoading(false);
      });
  }, [activePulse, pulseFit, notify]);

  const presets = detections[primary.id]?.presets ?? DEFAULT_GITT_PRESETS;
  const primaryMass = parsePositive(massOverrides[primary.id]) ?? primary.massMg;
  const previewLCharUm = estimateLCharUm(settings, primaryMass);

  const allSegments = useMemo(() => {
    const items: { doc: CexDocument; result: GittFitResult; segment: GittFittedSegment }[] = [];
    for (const run of runs) {
      for (const seg of run.result.segments) {
        items.push({ doc: run.doc, result: run.result, segment: seg });
      }
    }
    return items;
  }, [runs]);

  const visibleSegments = useMemo(
    () => (plotLayout === "overlay" && dirFilter !== "both"
      ? allSegments.filter((s) => s.segment.direction === dirFilter)
      : allSegments),
    [allSegments, plotLayout, dirFilter],
  );

  const multiDoc = runs.length > 1;
  const axes = useMemo(() => gittAxes(runs), [runs]);
  const xAxisLabel = axes.label(xKind);
  const diffDraft = axisDrafts[axes.key(xKind)];
  const diffAxisParsed = useMemo(
    () => parseAxisRange(diffDraft.min, diffDraft.max),
    [diffDraft],
  );

  // Auto scale exponent for linear D_Li+ (×10^n) mode (like journal figures: D_Li+ (10⁻¹² cm²/s))
  const linearExp = useMemo(() => {
    const loX = diffAxisParsed.range?.min ?? -Infinity;
    const hiX = diffAxisParsed.range?.max ?? Infinity;
    const inRangeVals: number[] = [];
    const allVals: number[] = [];
    for (const item of visibleSegments) {
      for (const p of item.segment.pulses) {
        if (p.dLi != null && (p.valid || showFiltered)) {
          allVals.push(p.dLi);
          const x = axes.value(p, xKind);
          if (x != null && x >= loX && x <= hiX) inRangeVals.push(p.dLi);
        }
      }
    }
    return autoScaleExponent(inRangeVals.length ? inRangeVals : allVals);
  }, [axes, visibleSegments, showFiltered, xKind, diffAxisParsed.range]);

  const linearFactor = 10 ** linearExp;
  const diffYAxisLabel = diffYScale === "log"
    ? "扩散系数 (cm²/s)"
    : diffYScale === "linear"
      ? `扩散系数 (${formatPower10(linearExp)} cm²/s)`
      : "对数扩散系数 (cm²/s)";

  const pulseDiffY = useCallback((p: GittPulse): number | null => {
    if (diffYScale === "log") return p.dLi;
    if (diffYScale === "linear") return p.dLi != null ? p.dLi / linearFactor : null;
    return p.log10D;
  }, [diffYScale, linearFactor]);

  // Unified color & name assignment for split mode (same doc+cycle = same color on left Charge & right Discharge)
  const splitColorMap = useMemo(() => {
    const map = new Map<string, { color: string; title: string }>();
    const cyclesByDoc = new Map<string, Set<number>>();
    for (const item of allSegments) {
      const set = cyclesByDoc.get(item.doc.id) ?? new Set<number>();
      set.add(item.segment.cycleSpan?.[0] ?? item.segment.index);
      cyclesByDoc.set(item.doc.id, set);
    }
    const seenCyclesPerDoc = new Map<string, number>();
    for (const item of allSegments) {
      const key = splitGroupKey(item.doc.id, item.segment);
      if (!map.has(key)) {
        const multiCycleInDoc = (cyclesByDoc.get(item.doc.id)?.size ?? 0) > 1;
        const cycleOrderInDoc = seenCyclesPerDoc.get(item.doc.id) ?? 0;
        seenCyclesPerDoc.set(item.doc.id, cycleOrderInDoc + 1);
        const docBaseIdx = docIndexMap.get(item.doc.id) ?? map.size;
        const color = cycleOrderInDoc === 0
          ? colorOfDoc(item.doc.id, docBaseIdx)
          : sampleCategoricalStyle(plotStyle.categoricalPalette, docBaseIdx + cycleOrderInDoc).color;
        map.set(key, {
          color,
          title: splitSeriesTitle(displayNameOf(item.doc), item.segment, multiDoc, multiCycleInDoc),
        });
      }
    }
    return map;
  }, [allSegments, multiDoc, docIndexMap, colorOfDoc, plotStyle.categoricalPalette, displayNameOf]);

  // Overlay diffusion series
  const { diffusionSeries, pulseLookup } = useMemo(() => {
    const series: EcSeries[] = [];
    const lookup = new Map<string, PulseRef>();
    const seenPerDoc = new Map<string, number>();
    visibleSegments.forEach((item, idx) => {
      const segOrderInDoc = seenPerDoc.get(item.doc.id) ?? 0;
      seenPerDoc.set(item.doc.id, segOrderInDoc + 1);
      const docBaseIdx = docIndexMap.get(item.doc.id) ?? idx;
      const color = segOrderInDoc === 0 || multiDoc
        ? colorOfDoc(item.doc.id, docBaseIdx)
        : sampleCategoricalStyle(plotStyle.categoricalPalette, docBaseIdx + segOrderInDoc).color;
      const docLabel = displayNameOf(item.doc);
      const baseName = overlaySeriesTitle(docLabel, item.segment, multiDoc);
      const validPts: [number, number | null][] = [];
      const validSteps: (number | null)[] = [];
      const filteredPts: [number, number | null][] = [];
      const filteredSteps: (number | null)[] = [];
      const qocvPts: [number, number | null][] = [];
      const qocvSteps: (number | null)[] = [];

      for (const p of item.segment.pulses) {
        const x = axes.value(p, xKind);
        if (x == null) continue;
        const yVal = pulseDiffY(p);
        lookup.set(`${baseName}:${p.step}`, {
          docId: item.doc.id,
          docName: docLabel,
          segmentId: item.segment.id,
          segmentLabel: cycleSegmentLabel(item.segment),
          step: p.step,
        });
        if (p.valid && yVal != null) {
          validPts.push([x, yVal]);
          validSteps.push(p.step);
        } else if (showFiltered && yVal != null) {
          filteredPts.push([x, yVal]);
          filteredSteps.push(p.step);
        }
        if (showQocv && p.eOcvV != null) {
          qocvPts.push([x, p.eOcvV]);
          qocvSteps.push(p.step);
        }
      }

      if (validPts.length) {
        series.push({
          name: baseName,
          data: validPts,
          recordNumbers: validSteps,
          color,
          yAxisIndex: 0,
          symbol: item.segment.direction === "charge" ? "circle" : "diamond",
        });
      }
      if (showFiltered && filteredPts.length) {
        const filtName = `${baseName} · 已过滤点`;
        for (const st of filteredSteps) {
          if (st != null) {
            lookup.set(`${filtName}:${st}`, {
              docId: item.doc.id,
              docName: docLabel,
              segmentId: item.segment.id,
              segmentLabel: cycleSegmentLabel(item.segment),
              step: st,
            });
          }
        }
        series.push({
          name: filtName,
          data: filteredPts,
          recordNumbers: filteredSteps,
          color,
          yAxisIndex: 0,
          hollow: true,
          dashed: true,
        });
      }
      if (showQocv && qocvPts.length) {
        series.push({
          name: `${baseName} · 平衡电位 QOCV`,
          data: qocvPts,
          recordNumbers: qocvSteps,
          color,
          yAxisIndex: 1,
          dashed: true,
        });
      }
    });
    return { diffusionSeries: series, pulseLookup: lookup };
  }, [axes, visibleSegments, multiDoc, xKind, pulseDiffY, showFiltered, showQocv, docIndexMap, colorOfDoc, plotStyle.categoricalPalette, displayNameOf]);

  // Split diffusion series (Left = Charge, Right = Discharge)
  const { splitDiffCharge, splitDiffDischarge, splitPulseLookup } = useMemo(() => {
    const charge: EcSeries[] = [];
    const discharge: EcSeries[] = [];
    const lookup = new Map<string, PulseRef>();

    for (const item of allSegments) {
      const info = splitColorMap.get(splitGroupKey(item.doc.id, item.segment));
      if (!info) continue;
      const side = item.segment.direction;
      const target = side === "charge" ? charge : discharge;
      const validPts: [number, number | null][] = [];
      const validSteps: (number | null)[] = [];
      const filteredPts: [number, number | null][] = [];
      const filteredSteps: (number | null)[] = [];

      for (const p of item.segment.pulses) {
        const x = axes.value(p, xKind);
        if (x == null) continue;
        const yVal = pulseDiffY(p);
        lookup.set(`${side}:${info.title}:${p.step}`, {
          docId: item.doc.id,
          docName: item.doc.name,
          segmentId: item.segment.id,
          segmentLabel: cycleSegmentLabel(item.segment),
          step: p.step,
        });
        if (p.valid && yVal != null) {
          validPts.push([x, yVal]);
          validSteps.push(p.step);
        } else if (showFiltered && yVal != null) {
          filteredPts.push([x, yVal]);
          filteredSteps.push(p.step);
        }
      }
      if (validPts.length) {
        target.push({
          name: info.title,
          data: validPts,
          recordNumbers: validSteps,
          color: info.color,
          symbol: "circle",
        });
      }
      if (showFiltered && filteredPts.length) {
        const filtName = `${info.title} · 已过滤点`;
        for (const st of filteredSteps) {
          if (st != null) {
            lookup.set(`${side}:${filtName}:${st}`, {
              docId: item.doc.id,
              docName: item.doc.name,
              segmentId: item.segment.id,
              segmentLabel: cycleSegmentLabel(item.segment),
              step: st,
            });
          }
        }
        target.push({
          name: filtName,
          data: filteredPts,
          recordNumbers: filteredSteps,
          color: info.color,
          hollow: true,
          dashed: true,
        });
      }
    }
    return { splitDiffCharge: charge, splitDiffDischarge: discharge, splitPulseLookup: lookup };
  }, [axes, allSegments, splitColorMap, xKind, pulseDiffY, showFiltered]);

  // Resistance / Polarization series (both overlay and split)
  const resistXKind: XAxisKind = resistMetric === "qocv" && xKind === "voltage" ? "capacity" : xKind;
  const resistXLabel = axes.label(resistXKind);

  const activeXKind: XAxisKind = tab === "resistance" ? resistXKind : xKind;
  const activeXLabel = tab === "resistance" ? resistXLabel : xAxisLabel;
  const activeAxisKey = axes.key(activeXKind);
  const currentAxisDraft = axisDrafts[activeAxisKey];
  const { range: xRange, invalid: xRangeError } = useMemo(
    () => parseAxisRange(currentAxisDraft.min, currentAxisDraft.max),
    [currentAxisDraft.min, currentAxisDraft.max],
  );

  const setAxisDraft = useCallback((field: "min" | "max", value: string) => {
    setAxisDrafts((current) => ({
      ...current,
      [activeAxisKey]: { ...current[activeAxisKey], [field]: value },
    }));
  }, [activeAxisKey]);

  const resetAxisDraft = useCallback(() => {
    setAxisDrafts((current) => ({
      ...current,
      [activeAxisKey]: { min: "", max: "" },
    }));
  }, [activeAxisKey]);

  const activeXExtent = useMemo<[number, number] | null>(() => {
    let min = Infinity;
    let max = -Infinity;
    const segs = plotLayout === "split" ? allSegments : visibleSegments;
    for (const item of segs) {
      for (const p of item.segment.pulses) {
        if (tab === "diffusion" && !p.valid && !showFiltered) continue;
        const x = axes.value(p, activeXKind);
        if (x == null || !Number.isFinite(x)) continue;
        min = Math.min(min, x);
        max = Math.max(max, x);
      }
    }
    return Number.isFinite(min) && Number.isFinite(max) ? [min, max] : null;
  }, [axes, allSegments, visibleSegments, plotLayout, tab, showFiltered, activeXKind]);

  const { resistanceSeries, splitResistCharge, splitResistDischarge, resistYLabel } = useMemo(() => {
    const labelMap: Record<ResistMetric, string> = {
      rir: "瞬时内阻 (Ω)",
      overpotential: "总过电位 (mV)",
      drift: "弛豫漂移 (mV/h)",
      qocv: "平衡电位 (V)",
    };
    const metricVal = (p: GittPulse) =>
      resistMetric === "rir"
        ? p.rIrOhm
        : resistMetric === "overpotential"
          ? p.overpotentialMv
          : resistMetric === "drift"
            ? (p.tailDriftMvH != null ? Math.abs(p.tailDriftMvH) : null)
            : p.eOcvV;

    const overlay: EcSeries[] = [];
    const seenResPerDoc = new Map<string, number>();
    visibleSegments.forEach((item, idx) => {
      const segOrderInDoc = seenResPerDoc.get(item.doc.id) ?? 0;
      seenResPerDoc.set(item.doc.id, segOrderInDoc + 1);
      const docBaseIdx = docIndexMap.get(item.doc.id) ?? idx;
      const color = segOrderInDoc === 0 || multiDoc
        ? colorOfDoc(item.doc.id, docBaseIdx)
        : sampleCategoricalStyle(plotStyle.categoricalPalette, docBaseIdx + segOrderInDoc).color;
      const baseName = overlaySeriesTitle(displayNameOf(item.doc), item.segment, multiDoc);
      const pts: [number, number | null][] = [];
      const steps: (number | null)[] = [];
      for (const p of item.segment.pulses) {
        const x = axes.value(p, resistXKind);
        const y = metricVal(p);
        if (x == null || y == null) continue;
        pts.push([x, y]);
        steps.push(p.step);
      }
      if (pts.length) {
        overlay.push({
          name: baseName,
          data: pts,
          recordNumbers: steps,
          color,
          symbol: item.segment.direction === "charge" ? "circle" : "diamond",
        });
      }
    });

    const charge: EcSeries[] = [];
    const discharge: EcSeries[] = [];
    for (const item of allSegments) {
      const info = splitColorMap.get(splitGroupKey(item.doc.id, item.segment));
      if (!info) continue;
      const pts: [number, number | null][] = [];
      const steps: (number | null)[] = [];
      for (const p of item.segment.pulses) {
        const x = axes.value(p, resistXKind);
        const y = metricVal(p);
        if (x == null || y == null) continue;
        pts.push([x, y]);
        steps.push(p.step);
      }
      if (pts.length) {
        (item.segment.direction === "charge" ? charge : discharge).push({
          name: info.title,
          data: pts,
          recordNumbers: steps,
          color: info.color,
          symbol: "circle",
        });
      }
    }

    return {
      resistanceSeries: overlay,
      splitResistCharge: charge,
      splitResistDischarge: discharge,
      resistYLabel: labelMap[resistMetric],
    };
  }, [axes, visibleSegments, allSegments, splitColorMap, multiDoc, resistXKind, resistMetric, docIndexMap, colorOfDoc, plotStyle.categoricalPalette, displayNameOf]);

  const activeSegmentPulses = useMemo(() => {
    if (!activePulse) return [];
    const run = runs.find((r) => r.doc.id === activePulse.docId);
    const seg = run?.result.segments.find((s) => s.id === activePulse.segmentId);
    return seg?.pulses ?? [];
  }, [runs, activePulse]);

  const activePulsePos = useMemo(
    () => activeSegmentPulses.findIndex((p) => p.step === activePulse?.step),
    [activeSegmentPulses, activePulse],
  );

  const handleOverlayPointClick = useCallback((stepNumber: number, seriesName: string) => {
    const found = pulseLookup.get(`${seriesName}:${stepNumber}`);
    if (found) {
      setActivePulse(found);
      setTab("pulse");
      return;
    }
    for (const item of allSegments) {
      if (item.segment.pulses.some((p) => p.step === stepNumber)) {
        setActivePulse({
          docId: item.doc.id,
          docName: item.doc.name,
          segmentId: item.segment.id,
          segmentLabel: cycleSegmentLabel(item.segment),
          step: stepNumber,
        });
        setTab("pulse");
        return;
      }
    }
  }, [pulseLookup, allSegments]);

  const handleSplitPointClick = useCallback(
    (stepNumber: number, seriesName: string, side: "charge" | "discharge") => {
      const found = splitPulseLookup.get(`${side}:${seriesName}:${stepNumber}`);
      if (found) {
        setActivePulse(found);
        setTab("pulse");
        return;
      }
      for (const item of allSegments) {
        if (item.segment.direction === side && item.segment.pulses.some((p) => p.step === stepNumber)) {
          setActivePulse({
            docId: item.doc.id,
            docName: item.doc.name,
            segmentId: item.segment.id,
            segmentLabel: cycleSegmentLabel(item.segment),
            step: stepNumber,
          });
          setTab("pulse");
          return;
        }
      }
    },
    [splitPulseLookup, allSegments],
  );

  const figureMetadata = useMemo(() => ({
    ...gittFigureMetadata(runs, tab === "pulse" ? null : activeXKind),
    layout: plotLayout,
    diffYScale,
    ...(diffYScale === "linear" ? { linearExponent: linearExp } : {}),
    ...(xRange && tab !== "pulse" ? { xRange } : {}),
  }), [runs, tab, activeXKind, plotLayout, diffYScale, linearExp, xRange]);

  const allTableRows = useMemo(() => allSegments.flatMap((item) => item.segment.pulses.map((p) => ({
    docId: item.doc.id,
    docName: displayNameOf(item.doc),
    segmentId: item.segment.id,
    segmentLabel: cycleSegmentLabel(item.segment),
    pulse: p,
  }))), [allSegments, displayNameOf]);

  const handleLegendClickRename = useCallback(
    (seriesName: string) => {
      const matched = activeDocs.find((d) => {
        const lbl = displayNameOf(d);
        return seriesName === lbl || seriesName.startsWith(`${lbl} · `);
      });
      if (!matched) return;
      setSidebarTab("workset");
      setRenameTargetId(matched.id);
    },
    [activeDocs, displayNameOf, setSidebarTab, setRenameTargetId],
  );

  const exportCsv = useCallback(async () => {
    if (!exportSnapshot || exporting) return;
    setExporting(true);
    try {
      const browserColumns = [
        "sample", "segment", "direction", "step", "pulse_index", "valid", "E_ocv_V",
        "cum_specific_capacity_mAh_g", "soc_pct", "dEs_mV", "dEt_mV", "R2", "D_Li_cm2_s",
        "log10_D", "R_IR_ohm", "overpotential_mV", "issues",
        "cum_capacity_mAh", "capacity_axis_unit", "capacity_axis_value",
      ];
      const browserData = allTableRows.map((row) => [
        row.docName, row.segmentLabel, row.pulse.direction, row.pulse.step, row.pulse.pulseIndex,
        row.pulse.valid ? 1 : 0, row.pulse.eOcvV, row.pulse.cumSpecificCapacity, row.pulse.socPct,
        row.pulse.dEsMv, row.pulse.dEtMv, row.pulse.r2, row.pulse.dLi, row.pulse.log10D,
        row.pulse.rIrOhm, row.pulse.overpotentialMv, row.pulse.issues.join(";"),
        row.pulse.cumCapacityMah, axes.capacityUnit, axes.capacity(row.pulse),
      ]);
      const baseName = runs.length === 1 ? `${runs[0].doc.name}-GITT` : "CEX-GITT-对比";
      const res = await exportCexGittTable(
        baseName,
        exportSnapshot,
        { columns: browserColumns, rows: browserData },
      );
      if (!res.cancelled) {
        notify(res.ok ? "success" : "error", res.ok ? "已导出 GITT CSV 表格" : (res.error ?? "导出失败"));
      }
    } catch (err) {
      notify("error", errorText(err));
    } finally {
      setExporting(false);
    }
  }, [runs, allTableRows, axes, exportSnapshot, exporting, notify]);

  const copyTable = useCallback(async () => {
    if (!allTableRows.length || !exportSnapshot) return;
    const header = ["样品", "GITT圈/段", "工步", "脉冲#", "有效", "E_ocv(V)", axes.label("capacity"), "SOC(%)", "ΔEs(mV)", "ΔEt(mV)", "R²", "D_Li+(cm²/s)", "R_IR(Ω)", "过电位(mV)", "说明"];
    const lines = [
      header.join("\t"),
      ...allTableRows.map((r) => [
        r.docName,
        r.segmentLabel,
        r.pulse.step,
        r.pulse.pulseIndex,
        r.pulse.valid ? "是" : "否",
        formatNum(r.pulse.eOcvV, 4),
        formatNum(axes.capacity(r.pulse), 2),
        formatNum(r.pulse.socPct, 1),
        formatNum(r.pulse.dEsMv, 2),
        formatNum(r.pulse.dEtMv, 2),
        formatNum(r.pulse.r2, 4),
        r.pulse.dLi != null ? r.pulse.dLi.toExponential(3) : "",
        formatNum(r.pulse.rIrOhm, 1),
        formatNum(r.pulse.overpotentialMv, 1),
        r.pulse.issueTexts.join("; "),
      ].join("\t")),
    ].join("\n");
    try {
      await navigator.clipboard.writeText(lines);
      notify("success", "已复制 GITT 表格到剪贴板");
    } catch (err) {
      notify("error", errorText(err));
    }
  }, [allTableRows, axes, exportSnapshot, notify]);

  const waveformSeries = useMemo<EcSeries[]>(() => {
    if (!pulseDetail) return [];
    const out: EcSeries[] = [];
    if (pulseDetail.waveform.preRest.length) {
      out.push({ name: "前静置", data: pulseDetail.waveform.preRest, color: "#64748b", dashed: true });
    }
    if (pulseDetail.waveform.pulse.length) {
      out.push({ name: "脉冲", data: pulseDetail.waveform.pulse, color: COMPARE_COLORS[0] });
    }
    if (pulseDetail.waveform.postRest.length) {
      out.push({ name: "后静置", data: pulseDetail.waveform.postRest, color: COMPARE_COLORS[1] });
    }
    return out;
  }, [pulseDetail]);

  const sqrtSeries = useMemo<EcSeries[]>(() => {
    if (!pulseDetail) return [];
    const out: EcSeries[] = [];
    if (pulseDetail.sqrtPlot.measured.length) {
      out.push({ name: "实测点", data: pulseDetail.sqrtPlot.measured, color: COMPARE_COLORS[0] });
    }
    if (pulseDetail.sqrtPlot.fitLine.length) {
      out.push({ name: "线性拟合", data: pulseDetail.sqrtPlot.fitLine, color: "#dc2626", dashed: true });
    }
    return out;
  }, [pulseDetail]);

  const primaryRun = runs.find((r) => r.doc.id === primary.id) ?? runs[0];
  const anySaved = runs.some((r) => r.result.saved);
  const anyCanSave = runs.some((r) => r.result.canSave);

  const canExportPlot = Boolean(
    exportSnapshot
    && ((tab === "diffusion" && (plotLayout === "split" ? splitDiffCharge.length || splitDiffDischarge.length : diffusionSeries.length))
      || (tab === "resistance" && (plotLayout === "split" ? splitResistCharge.length || splitResistDischarge.length : resistanceSeries.length))),
  );

  useEffect(() => {
    if (!active || !onExportCapabilities) return;
    onExportCapabilities({
      canQuickImage: Boolean(canExportPlot),
      onQuickPng: () => void exportActionsRef.current?.quickPng(),
      onQuickSvg: () => void exportActionsRef.current?.quickSvg(),
      canPublication: Boolean(canExportPlot),
      onPublication: () => exportActionsRef.current?.openPublication(),
      canExtraTable: Boolean(exportSnapshot) && !exporting,
      extraTableLabel: "导出 GITT 脉冲汇总 CSV",
      onExtraTable: () => void exportCsv(),
    });
  }, [active, onExportCapabilities, canExportPlot, exportSnapshot, exporting, exportCsv]);

  const axisRangeBar = (
    <div
      className="flex flex-wrap items-center gap-2 border-t border-[var(--divider)] bg-[var(--bg-sidebar)] px-3 py-1.5 text-[11px] text-[var(--text-secondary)]"
      role="group"
      aria-label="下轴范围设置"
    >
      <span>下轴 {activeXLabel}</span>
      <input
        type="number"
        step="any"
        aria-label="下轴最小值"
        placeholder="自动"
        className="cex-input h-6 w-20 text-[11px] tabular-nums"
        value={currentAxisDraft.min}
        onChange={(e) => setAxisDraft("min", e.target.value)}
      />
      <span>–</span>
      <input
        type="number"
        step="any"
        aria-label="下轴最大值"
        placeholder="自动"
        className="cex-input h-6 w-20 text-[11px] tabular-nums"
        value={currentAxisDraft.max}
        onChange={(e) => setAxisDraft("max", e.target.value)}
      />
      {(currentAxisDraft.min !== "" || currentAxisDraft.max !== "") && (
        <button
          type="button"
          className="text-[11px] font-medium text-[var(--accent)] hover:underline"
          onClick={resetAxisDraft}
        >
          全范围
        </button>
      )}
      {xRangeError && (
        <span className="text-[11px] text-[var(--danger-text)]" role="alert">
          {xRangeError}
        </span>
      )}
      {activeXExtent && (
        <span className="ml-auto text-[11px] tabular-nums text-[var(--text-tertiary)]">
          实测 {activeXKind === "voltage"
            ? `${activeXExtent[0].toFixed(2)}–${activeXExtent[1].toFixed(2)} V`
            : activeXKind === "soc"
              ? `${activeXExtent[0].toFixed(0)}–${activeXExtent[1].toFixed(0)}%`
              : `${activeXExtent[0].toFixed(1)}–${activeXExtent[1].toFixed(1)} ${axes.capacityUnit}`}
        </span>
      )}
    </div>
  );

  const gittAnalysisContent = (
    <div className="space-y-3 text-[12px]">
      <div className="flex items-center justify-between gap-2">
        <div>
          <div className="text-[12px] font-semibold text-[var(--text-primary)]">GITT 扩散拟合</div>
          {anySaved ? (
            <span className="inline-flex items-center gap-1 text-[11px] text-[var(--success)]">
              <Save size={11} /> 已保存至样品库
            </span>
          ) : anyCanSave ? (
            <span className="text-[11px] text-[var(--text-secondary)]">拟合后自动保存</span>
          ) : (
            <span className="text-[11px] text-[var(--text-secondary)]">添加到样品后自动持久化</span>
          )}
        </div>
        <Button kind="primary" className="h-7 px-2.5 text-[11px]" disabled={!canRun || busy} onClick={() => void runFit(true)}>
          <RefreshCw size={12} className={busy ? "animate-spin" : ""} />
          {busy ? "拟合中…" : stale ? "重新拟合" : "拟合"}
        </Button>
      </div>

      {(stale || busy || invalidGeometry) && (
        <div className="rounded-[var(--radius-input)] border border-[color-mix(in_srgb,var(--warning)_40%,var(--divider))] bg-[color-mix(in_srgb,var(--warning)_10%,transparent)] px-2.5 py-1.5 text-[11px] text-[var(--warning-text)]">
          {invalidGeometry ? "请填写有效的电极面积或直径。" : busy
            ? "拟合中，请等待拟合完成后再导出。"
            : "参数或选圈已变更，请点击「重新拟合」后再导出。"}
        </div>
      )}

      {/* GITT 圈段选择（文件清单改由左侧共享工作集控制） */}
      <section className="space-y-2">
        <div className="text-[11px] font-semibold text-[var(--text-secondary)]">当前分析电池与 GITT 圈次</div>
        {activeDocs.map((doc) => {
          const det = detections[doc.id];
          const detErr = detectErrors[doc.id];
          const chosen = selectedSegments[doc.id] ?? [];
          const groups = det?.detected ? groupGittSegments(det.segments) : [];

          return (
            <div key={doc.id} className="rounded-[var(--radius-input)] border border-[var(--divider)] bg-[var(--bg-panel)] p-2">
              <div className="flex min-w-0 items-center gap-2 font-medium" title={doc.path}>
                <span className="min-w-0 flex-1 truncate text-[var(--text-primary)]">{displayNameOf(doc)}</span>
                {det && (
                  <span className="shrink-0 rounded bg-[var(--selected)] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)]">
                    {det.detected ? `${groups.length} 圈` : "非 GITT"}
                  </span>
                )}
              </div>

              {doc.id === primary.id && det?.saved?.staleReason && (
                <p className="mt-1.5 text-[11px] text-[var(--warning-text)]">{det.saved.staleReason}</p>
              )}
              {detErr && (
                <p className="mt-1.5 text-[11px] text-[var(--danger-text)]">{detErr}</p>
              )}
              {!det && !detErr && (
                <p className="mt-1.5 text-[11px] text-[var(--text-secondary)]">正在识别 GITT 工步结构…</p>
              )}

              {det && !det.detected && (
                <div className="mt-1.5 space-y-1 text-[11px] text-[var(--text-secondary)]">
                  <p>
                    {det.protocolStyle === "abnormal_pulse"
                      ? `${det.protocolLabel}${det.firstPulseCycle != null ? ` · 首脉冲 C${det.firstPulseCycle}${det.firstPulseStep != null ? ` 第 ${det.firstPulseStep} 步` : ""}` : ""}`
                      : `未检测到 GITT 脉冲–静置序列（需要连续至少 ${settings.minPulsesPerSegment} 个定时充放电脉冲与静置交替）。`}
                  </p>
                  {det.preConditioningCycles > 0 && (
                    <p className="text-[var(--text-primary)]">
                      前置常规活化：{det.preConditioningCycleNumbers?.length
                        ? `C${det.preConditioningCycleNumbers[0]}${det.preConditioningCycleNumbers.length > 1 ? `–C${det.preConditioningCycleNumbers[det.preConditioningCycleNumbers.length - 1]}` : ""}（${det.preConditioningCycles} 圈）`
                        : `${det.preConditioningCycles} 圈`}
                    </p>
                  )}
                  {(det.pulseWarnings ?? []).length > 0 && (
                    <p className="rounded bg-[color-mix(in_srgb,var(--warning)_10%,transparent)] px-2 py-1 text-[var(--warning-text)]">
                      {(det.pulseWarnings ?? []).join("；")}
                    </p>
                  )}
                </div>
              )}

              {det && det.detected && (
                <div className="mt-2 space-y-1.5">
                  <div className="rounded bg-[var(--bg-sidebar)] px-2 py-1 text-[11px] text-[var(--text-secondary)]">
                    <div className="font-medium text-[var(--text-primary)]">{det.protocolLabel}</div>
                    <div>
                      脉冲 {Math.round(det.segments[0]?.nominalPulseSec ?? 0)} s / 静置 {Math.round(det.segments[0]?.nominalRestSec ?? 0)} s
                      {det.firstPulseCycle != null && ` · 首脉冲 C${det.firstPulseCycle}${det.firstPulseStep != null ? ` 步${det.firstPulseStep}` : ""}`}
                    </div>
                    {(det.pulseWarnings ?? []).length > 0 && (
                      <div className="mt-1 text-[var(--warning-text)]">
                        {(det.pulseWarnings ?? []).join("；")}
                      </div>
                    )}
                  </div>

                  <label className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-secondary)]">
                    <span>质量覆盖 (mg)</span>
                    <input
                      type="number"
                      step="any"
                      min={0}
                      className="cex-input h-6 w-24 text-right text-[11px] tabular-nums"
                      placeholder={doc.massMg != null ? `${Number(doc.massMg.toFixed(4))} (CEX)` : "未设质量"}
                      value={massOverrides[doc.id] ?? ""}
                      onChange={(e) => setMassOverrides((prev) => ({ ...prev, [doc.id]: e.target.value }))}
                    />
                  </label>

                  <div className="flex flex-wrap gap-1 pt-0.5 text-[11px]">
                    <button
                      type="button"
                      className="rounded border border-[var(--divider)] px-1.5 py-0.5 hover:bg-[var(--hover)]"
                      onClick={() => setSelectedSegments((prev) => ({
                        ...prev,
                        [doc.id]: firstCompleteCycleSelection(det.segments),
                      }))}
                    >
                      首个完整圈
                    </button>
                    <button
                      type="button"
                      className="rounded border border-[var(--divider)] px-1.5 py-0.5 hover:bg-[var(--hover)]"
                      onClick={() => setSelectedSegments((prev) => ({
                        ...prev,
                        [doc.id]: det.segments.map((s) => s.id),
                      }))}
                    >
                      全选
                    </button>
                    <button
                      type="button"
                      className="rounded border border-[var(--divider)] px-1.5 py-0.5 hover:bg-[var(--hover)]"
                      onClick={() => setSelectedSegments((prev) => ({
                        ...prev,
                        [doc.id]: det.segments.filter((s) => s.direction === "charge").map((s) => s.id),
                      }))}
                    >
                      仅充电
                    </button>
                    <button
                      type="button"
                      className="rounded border border-[var(--divider)] px-1.5 py-0.5 hover:bg-[var(--hover)]"
                      onClick={() => setSelectedSegments((prev) => ({
                        ...prev,
                        [doc.id]: det.segments.filter((s) => s.direction === "discharge").map((s) => s.id),
                      }))}
                    >
                      仅放电
                    </button>
                  </div>

                  <div className="max-h-40 space-y-1 overflow-y-auto pr-0.5">
                    {groups.map((grp) => {
                      const grpIds = grp.segments.map((s) => s.id);
                      const allOn = grpIds.every((id) => chosen.includes(id));
                      const someOn = grpIds.some((id) => chosen.includes(id));
                      return (
                        <div
                          key={grp.key}
                          className={`rounded border px-1.5 py-1 text-[11px] ${
                            someOn ? "border-[var(--accent)]/40 bg-[var(--selected)]/40" : "border-[var(--divider)]/70"
                          }`}
                        >
                          <label className="flex items-center gap-1.5 font-medium">
                            <input
                              type="checkbox"
                              checked={allOn}
                              ref={(el) => {
                                if (el) el.indeterminate = someOn && !allOn;
                              }}
                              onChange={(e) => {
                                const next = e.target.checked
                                  ? [...new Set([...chosen, ...grpIds])]
                                  : chosen.filter((id) => !grpIds.includes(id));
                                setSelectedSegments((prev) => ({ ...prev, [doc.id]: next }));
                              }}
                            />
                            <span className="text-[var(--text-primary)]">{grp.label}</span>
                            <span className="ml-auto rounded bg-[var(--bg-sidebar)] px-1 py-0.5 text-[11px] text-[var(--text-secondary)]">
                              {grp.note}
                            </span>
                          </label>
                          <div className="mt-1 flex flex-wrap gap-x-2.5 gap-y-0.5 pl-4 text-[11px]">
                            {grp.segments.map((seg) => {
                              const on = chosen.includes(seg.id);
                              return (
                                <label
                                  key={seg.id}
                                  className="inline-flex items-center gap-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                  title={seg.warnings.join("；") || `工步 ${seg.stepSpan[0]}–${seg.stepSpan[1]}`}
                                >
                                  <input
                                    type="checkbox"
                                    checked={on}
                                    onChange={(e) => {
                                      const next = e.target.checked
                                        ? [...chosen, seg.id]
                                        : chosen.filter((id) => id !== seg.id);
                                      setSelectedSegments((prev) => ({ ...prev, [doc.id]: next }));
                                    }}
                                  />
                                  <span className="font-medium text-[var(--text-primary)]">
                                    {seg.direction === "charge" ? "充电" : "放电"}
                                  </span>
                                  <span className="tabular-nums">{seg.pairedCount}/{seg.pulseCount}</span>
                                </label>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </section>

      {/* Geometry & Material Parameters */}
      <section className="space-y-2 border-t border-[var(--divider)] pt-2.5">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-semibold text-[var(--text-secondary)]">几何模型与材料参数</span>
          <span title={GEOMETRY_HINTS[settings.geometryMode]} className="cursor-help text-[var(--text-secondary)]">
            <HelpCircle size={13} />
          </span>
        </div>
        <Segmented
          value={settings.geometryMode}
          onChange={(mode) => setSettings((s) => ({ ...s, geometryMode: mode }))}
          options={[
            { value: "area", label: "电极面积" },
            { value: "sphere", label: "颗粒半径" },
            { value: "length", label: "扩散长度" },
          ]}
        />
        <p className="text-[11px] leading-snug text-[var(--text-secondary)]">
          {GEOMETRY_HINTS[settings.geometryMode]}
        </p>

        {settings.geometryMode === "area" && (
          <div className="space-y-1.5">
            <label className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-[var(--text-secondary)]">材料预设</span>
              <select
                aria-label="材料预设"
                className="cex-input h-7 w-36 text-[11px]"
                value={settings.materialPreset}
                onChange={(e) => {
                  const key = e.target.value;
                  const preset = presets[key];
                  if (preset) {
                    setSettings((s) => ({
                      ...s,
                      materialPreset: key,
                      molarMass: preset.molarMass,
                      molarVolume: preset.molarVolume,
                    }));
                  } else {
                    setSettings((s) => ({ ...s, materialPreset: "custom" }));
                  }
                }}
              >
                {Object.entries(presets).map(([key, item]) => (
                  <option key={key} value={key}>{item.label}</option>
                ))}
                <option value="custom">自定义</option>
              </select>
            </label>

            <div className="grid grid-cols-2 gap-2">
              <label className="flex flex-col gap-0.5 text-[11px] text-[var(--text-secondary)]">
                <span>摩尔质量 M_B (g/mol)</span>
                <input
                  type="number"
                  step="0.01"
                  className="cex-input h-7 tabular-nums"
                  value={settings.molarMass}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v) && v > 0) {
                      setSettings((s) => ({ ...s, materialPreset: "custom", molarMass: v }));
                    }
                  }}
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[11px] text-[var(--text-secondary)]">
                <span>摩尔体积 V_M (cm³/mol)</span>
                <input
                  type="number"
                  step="0.01"
                  className="cex-input h-7 tabular-nums"
                  value={settings.molarVolume}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v) && v > 0) {
                      setSettings((s) => ({ ...s, materialPreset: "custom", molarVolume: v }));
                    }
                  }}
                />
              </label>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <label className="flex flex-col gap-0.5 text-[11px] text-[var(--text-secondary)]">
                <span>极片直径 (mm)</span>
                <input
                  type="number"
                  step="0.5"
                  min={0.5}
                  className="cex-input h-7 tabular-nums"
                  value={diameterDraft}
                  onChange={(e) => {
                    setDiameterDraft(e.target.value);
                    const d = Number(e.target.value);
                    if (Number.isFinite(d) && d > 0) {
                      const a = areaFromDiameterMm(d);
                      setAreaDraft(a.toFixed(4));
                      setSettings((s) => ({ ...s, diameterMm: d, areaCm2: a }));
                    }
                  }}
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[11px] text-[var(--text-secondary)]">
                <span>电极面积 S (cm²)</span>
                <input
                  type="number"
                  step="0.001"
                  min={0.0001}
                  className="cex-input h-7 tabular-nums"
                  value={areaDraft}
                  onChange={(e) => {
                    setAreaDraft(e.target.value);
                    const a = Number(e.target.value);
                    if (Number.isFinite(a) && a > 0) {
                      setDiameterDraft("");
                      setSettings((s) => ({ ...s, diameterMm: null, areaCm2: a }));
                    }
                  }}
                />
              </label>
            </div>
          </div>
        )}

        {settings.geometryMode === "sphere" && (
          <label className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-secondary)]">
            <span>颗粒平均半径 R_s (μm)</span>
            <input
              type="number"
              step="0.1"
              min={0.01}
              className="cex-input h-7 w-24 text-right tabular-nums"
              value={settings.particleRadiusUm}
              onChange={(e) => {
                const v = Number(e.target.value);
                if (Number.isFinite(v) && v > 0) setSettings((s) => ({ ...s, particleRadiusUm: v }));
              }}
            />
          </label>
        )}

        {settings.geometryMode === "length" && (
          <label className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-secondary)]">
            <span>特征扩散长度 L (μm)</span>
            <input
              type="number"
              step="0.1"
              min={0.01}
              className="cex-input h-7 w-24 text-right tabular-nums"
              value={settings.diffusionLengthUm}
              onChange={(e) => {
                const v = Number(e.target.value);
                if (Number.isFinite(v) && v > 0) setSettings((s) => ({ ...s, diffusionLengthUm: v }));
              }}
            />
          </label>
        )}

        <div className="flex items-center justify-between rounded bg-[var(--bg-panel)] px-2 py-1 text-[11px] text-[var(--text-secondary)]">
          <span>有效扩散长度 L_char</span>
          <span className="font-medium tabular-nums text-[var(--text-primary)]">
            {previewLCharUm != null ? `${previewLCharUm.toFixed(3)} μm` : "需设置质量"}
          </span>
        </div>
      </section>

      {/* Fitting Method & Display Options */}
      <section className="space-y-2 border-t border-[var(--divider)] pt-2.5">
        <div className="text-[11px] font-semibold text-[var(--text-secondary)]">ΔEt 提取与质量门限</div>
        <Segmented
          value={settings.method}
          onChange={(m: GittMethod) => setSettings((s) => ({ ...s, method: m }))}
          options={[
            { value: "sqrt_fit", label: "E–√t 线性拟合" },
            { value: "two_point", label: "两点差值法" },
          ]}
        />

        {settings.method === "sqrt_fit" ? (
          <div className="grid grid-cols-2 gap-2">
            <label className="flex flex-col gap-0.5 text-[11px] text-[var(--text-secondary)]">
              <span>跳过初期 (s)</span>
              <input
                type="number"
                step="1"
                min={0}
                max={300}
                className="cex-input h-7 tabular-nums"
                value={settings.fitSkipSec}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (Number.isFinite(v) && v >= 0) setSettings((s) => ({ ...s, fitSkipSec: v }));
                }}
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[11px] text-[var(--text-secondary)]">
              <span>最小 R² 门限</span>
              <input
                type="number"
                step="0.01"
                min={0}
                max={0.999}
                className="cex-input h-7 tabular-nums"
                value={settings.minR2}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (Number.isFinite(v) && v >= 0 && v < 1) setSettings((s) => ({ ...s, minR2: v }));
                }}
              />
            </label>
          </div>
        ) : (
          <label className="flex items-center gap-2 text-[11px] text-[var(--text-secondary)]">
            <input
              type="checkbox"
              checked={settings.twoPointSkipFirst}
              onChange={(e) => setSettings((s) => ({ ...s, twoPointSkipFirst: e.target.checked }))}
            />
            <span>跳过脉冲首点 t₀</span>
          </label>
        )}

        <div className="space-y-1.5 border-t border-[var(--divider)] pt-2">
          <div className="text-[11px] font-semibold text-[var(--text-secondary)]">视图细项</div>
          <label className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-secondary)]">
            <span>线型</span>
            <select
              aria-label="绘图样式"
              className="cex-input h-6 text-[11px]"
              value={chartMode}
              onChange={(e) => setChartMode(e.target.value as EcChartMode)}
            >
              <option value="lineAndPoints">点线</option>
              <option value="line">折线</option>
              <option value="scatter">散点</option>
            </select>
          </label>
          {plotLayout === "overlay" && (
            <label className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-secondary)]">
              <span>方向筛选</span>
              <select
                aria-label="方向筛选"
                className="cex-input h-6 text-[11px]"
                value={dirFilter}
                onChange={(e) => setDirFilter(e.target.value as GittDirection | "both")}
              >
                <option value="both">充放电</option>
                <option value="charge">仅充电</option>
                <option value="discharge">仅放电</option>
              </select>
            </label>
          )}
          {plotLayout === "split" && (tab === "diffusion" ? xKind === "voltage" : resistXKind === "voltage") && (
            <label className="flex items-center gap-2 text-[11px] text-[var(--text-secondary)]">
              <input
                type="checkbox"
                checked={inverseDischargeX}
                onChange={(e) => setInverseDischargeX(e.target.checked)}
              />
              <span>放电电压倒序显示</span>
            </label>
          )}
          {tab === "diffusion" && (
            <>
              {plotLayout === "overlay" && (
                <label className="flex items-center gap-2 text-[11px] text-[var(--text-secondary)]">
                  <input type="checkbox" checked={showQocv} onChange={(e) => setShowQocv(e.target.checked)} />
                  <span>叠加平衡电位 QOCV</span>
                </label>
              )}
              <label className="flex items-center gap-2 text-[11px] text-[var(--text-secondary)]">
                <input type="checkbox" checked={showFiltered} onChange={(e) => setShowFiltered(e.target.checked)} />
                <span>显示 R² 已过滤点</span>
              </label>
            </>
          )}
        </div>
      </section>
    </div>
  );

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      {/* Right main workspace (zero secondary left sidebar!) */}
      <main className="flex min-h-0 min-w-0 flex-1 flex-col">
        {/* L2 single-row toolbar (38px, 0 wrap) */}
        <div
          data-ec-l2-strip="gitt"
          className="flex h-[38px] shrink-0 items-center gap-2 overflow-x-auto border-b border-[var(--divider)] bg-[var(--bg-sidebar)]/55 px-3 text-[12px]"
        >
          <Segmented
            value={tab}
            onChange={setTab}
            options={[
              { value: "diffusion", label: "扩散系数 D" },
              { value: "resistance", label: "极化内阻" },
              { value: "pulse", label: "单脉冲诊断" },
              { value: "table", label: "明细" },
            ]}
          />

          {(tab === "diffusion" || tab === "resistance") && (
            <>
              <Segmented
                value={plotLayout}
                onChange={setPlotLayout}
                options={[
                  { value: "split", label: "分栏" },
                  { value: "overlay", label: "叠图" },
                ]}
              />

              <select
                aria-label="横轴类型"
                className="cex-input h-7 shrink-0 text-[11px]"
                value={xKind}
                onChange={(e) => setXKind(e.target.value as XAxisKind)}
              >
                <option value="voltage">横轴: E (V)</option>
                <option value="capacity">横轴: {axes.label("capacity")}</option>
                <option value="soc">横轴: SOC</option>
              </select>

              {tab === "diffusion" ? (
                <select
                  aria-label="扩散系数纵轴"
                  className="cex-input h-7 shrink-0 text-[11px]"
                  value={diffYScale}
                  onChange={(e) => setDiffYScale(e.target.value as DiffYScale)}
                >
                  <option value="log10">log₁₀(D)</option>
                  <option value="log">对数 D</option>
                  <option value="linear">线性 D (×10ⁿ)</option>
                </select>
              ) : (
                <select
                  aria-label="极化指标"
                  className="cex-input h-7 shrink-0 text-[11px]"
                  value={resistMetric}
                  onChange={(e) => setResistMetric(e.target.value as ResistMetric)}
                >
                  <option value="rir">瞬时内阻 R_IR</option>
                  <option value="overpotential">总过电位 η</option>
                  <option value="drift">弛豫漂移</option>
                  <option value="qocv">平衡电位 QOCV</option>
                </select>
              )}
            </>
          )}

          <span className="flex-1" />

          <button
            type="button"
            onClick={() => toggleInspector("analysis")}
            className="hidden h-7 shrink-0 items-center gap-1 rounded-[var(--radius-button)] border border-[var(--divider)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--hover)] lg:inline-flex"
            title="打开右侧分析抽屉调整材料预设、极片面积与脉冲段"
          >
            <SlidersHorizontal size={11} />
            <span>模型参数</span>
          </button>

          <Button
            kind={stale ? "primary" : "secondary"}
            className="h-7 shrink-0 px-2.5 text-[11px]"
            disabled={!canRun || busy}
            onClick={() => void runFit(true)}
          >
            <RefreshCw size={12} className={busy ? "animate-spin" : ""} />
            {busy ? "拟合中…" : stale ? "重新拟合" : "拟合"}
          </Button>
        </div>

        {/* Summary KPI Strip */}
        {primaryRun && visibleSegments.length > 0 && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-[var(--divider)] bg-[var(--bg-sidebar)]/40 px-3 py-1 text-[11px] text-[var(--text-secondary)]">
            {visibleSegments.slice(0, 4).map((item) => (
              <div key={`${item.doc.id}:${item.segment.id}`} className="flex items-center gap-1.5">
                <span className="font-medium text-[var(--text-primary)]">
                  {overlaySeriesTitle(displayNameOf(item.doc), item.segment, multiDoc)}
                </span>
                <span className="tabular-nums">
                  中位 D = <strong className="text-[var(--text-primary)]">{formatSci(item.segment.summary.medianD)}</strong> cm²/s
                </span>
                <span className="tabular-nums">
                  R² = {formatNum(item.segment.summary.medianR2, 4)}
                </span>
                <span className="tabular-nums">
                  有效 {item.segment.summary.validPulses}/{item.segment.summary.totalPulses}
                </span>
              </div>
            ))}
            {visibleSegments.length > 4 && (
              <span>…共 {visibleSegments.length} 段</span>
            )}
          </div>
        )}

        {/* Content body */}
        <div className="min-h-0 flex-1 overflow-hidden p-2">
          {!runs.length ? (
            <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-[13px] text-[var(--text-secondary)]">
              <span>
                {busy
                  ? "正在计算 GITT 扩散系数…"
                  : canRun
                    ? "请点击右上角「拟合」或在右侧调参抽屉选择 GITT 圈次"
                    : "当前选中的文件未检测到 GITT 脉冲–静置序列"}
              </span>
            </div>
          ) : tab === "diffusion" ? (
            <div className="flex h-full flex-col">
              <div className="min-h-0 flex-1">
                {plotLayout === "split" ? (
                  splitDiffCharge.length || splitDiffDischarge.length ? (
                    <SplitGittChart
                      chargeSeries={splitDiffCharge}
                      dischargeSeries={splitDiffDischarge}
                      mode={chartMode}
                      xName={xAxisLabel}
                      yName={diffYAxisLabel}
                      yScale={diffYScale === "log" ? "log" : "value"}
                      formatY={diffYScale === "log" ? formatLogTick : undefined}
                      inverseDischargeX={xKind === "voltage" && inverseDischargeX}
                      xRange={xRange}
                      paperPreview={paperViewMode}
                      hideFloatingExport
                      exportActionsRef={exportActionsRef}
                      onRecord={handleSplitPointClick}
                      exportName={exportSnapshot ? `${primary.name}-GITT-D-split` : undefined}
                      figureMetadata={figureMetadata}
                    />
                  ) : (
                    <div className="flex h-full items-center justify-center text-[13px] text-[var(--text-secondary)]">
                      当前筛选条件下没有有效拟合点，可在右侧抽屉调低最小 R² 或勾选「显示 R² 已过滤点」。
                    </div>
                  )
                ) : diffusionSeries.length ? (
                  <EcLineChart
                    series={diffusionSeries}
                    mode={chartMode}
                    height="100%"
                    xName={xAxisLabel}
                    y1Name={diffYAxisLabel}
                    y1Scale={diffYScale === "log" ? "log" : "value"}
                    formatY1={diffYScale === "log" ? formatLogTick : undefined}
                    y2Name={showQocv ? "平衡电位 (V)" : undefined}
                    xRange={xRange}
                    zeroLine={false}
                    symmetricY={false}
                    plotStyle={plotStyle}
                    paperPreview={paperViewMode}
                    onAxisTitleClick={openInspectorForAxis}
                    onLegendClickRename={handleLegendClickRename}
                    hideFloatingExport
                    exportActionsRef={exportActionsRef}
                    onRecord={handleOverlayPointClick}
                    exportName={exportSnapshot ? `${primary.name}-GITT-D` : undefined}
                    figureMetadata={figureMetadata}
                  />
                ) : (
                  <div className="flex h-full items-center justify-center text-[13px] text-[var(--text-secondary)]">
                    当前筛选条件下没有有效拟合点，可在右侧抽屉调低最小 R² 或勾选「显示 R² 已过滤点」。
                  </div>
                )}
              </div>
              {axisRangeBar}
            </div>
          ) : tab === "resistance" ? (
            <div className="flex h-full flex-col">
              <div className="min-h-0 flex-1">
                {plotLayout === "split" ? (
                  splitResistCharge.length || splitResistDischarge.length ? (
                    <SplitGittChart
                      chargeSeries={splitResistCharge}
                      dischargeSeries={splitResistDischarge}
                      mode={chartMode}
                      xName={resistXLabel}
                      yName={resistYLabel}
                      inverseDischargeX={resistXKind === "voltage" && inverseDischargeX}
                      xRange={xRange}
                      paperPreview={paperViewMode}
                      hideFloatingExport
                      exportActionsRef={exportActionsRef}
                      onRecord={handleSplitPointClick}
                      exportName={exportSnapshot ? `${primary.name}-GITT-${resistMetric}-split` : undefined}
                      figureMetadata={figureMetadata}
                    />
                  ) : (
                    <div className="flex h-full items-center justify-center text-[13px] text-[var(--text-secondary)]">
                      当前段没有可绘制的极化/内阻数据。
                    </div>
                  )
                ) : resistanceSeries.length ? (
                  <EcLineChart
                    series={resistanceSeries}
                    mode={chartMode}
                    height="100%"
                    xName={resistXLabel}
                    y1Name={resistYLabel}
                    xRange={xRange}
                    zeroLine={false}
                    symmetricY={false}
                    plotStyle={plotStyle}
                    paperPreview={paperViewMode}
                    onAxisTitleClick={openInspectorForAxis}
                    onLegendClickRename={handleLegendClickRename}
                    hideFloatingExport
                    exportActionsRef={exportActionsRef}
                    onRecord={handleOverlayPointClick}
                    exportName={exportSnapshot ? `${primary.name}-GITT-${resistMetric}` : undefined}
                    figureMetadata={figureMetadata}
                  />
                ) : (
                  <div className="flex h-full items-center justify-center text-[13px] text-[var(--text-secondary)]">
                    当前段没有可绘制的极化/内阻数据。
                  </div>
                )}
              </div>
              {axisRangeBar}
            </div>
          ) : tab === "pulse" ? (
            <div className="flex h-full min-h-0 flex-col gap-2">
              <div className="flex flex-wrap items-center gap-2 border-b border-[var(--divider)] pb-2 text-[12px]">
                <select
                  aria-label="选择诊断脉冲"
                  className="cex-input h-7 max-w-xs text-[12px]"
                  value={activePulse ? `${activePulse.docId}:${activePulse.segmentId}:${activePulse.step}` : ""}
                  onChange={(e) => {
                    const [docId, segmentId, stepStr] = e.target.value.split(":");
                    const step = Number(stepStr);
                    const found = allSegments.find((s) => s.doc.id === docId && s.segment.id === segmentId);
                    if (found) {
                      setActivePulse({
                        docId,
                        docName: found.doc.name,
                        segmentId,
                        segmentLabel: cycleSegmentLabel(found.segment),
                        step,
                      });
                    }
                  }}
                >
                  {allSegments.map((item) => (
                    <optgroup key={`${item.doc.id}:${item.segment.id}`} label={overlaySeriesTitle(item.doc.name, item.segment, multiDoc)}>
                      {item.segment.pulses.map((p) => (
                        <option key={p.step} value={`${item.doc.id}:${item.segment.id}:${p.step}`}>
                          #{p.pulseIndex} · 工步 {p.step} · {p.eOcvV != null ? `${p.eOcvV.toFixed(3)} V` : "无 OCV"} · {p.valid ? "有效" : "已过滤"}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
                <Button
                  kind="ghost"
                  disabled={activePulsePos <= 0}
                  onClick={() => {
                    if (activePulse && activePulsePos > 0) {
                      setActivePulse({ ...activePulse, step: activeSegmentPulses[activePulsePos - 1].step });
                    }
                  }}
                >
                  <ChevronLeft size={14} /> 上一脉冲
                </Button>
                <Button
                  kind="ghost"
                  disabled={activePulsePos < 0 || activePulsePos >= activeSegmentPulses.length - 1}
                  onClick={() => {
                    if (activePulse && activePulsePos >= 0 && activePulsePos < activeSegmentPulses.length - 1) {
                      setActivePulse({ ...activePulse, step: activeSegmentPulses[activePulsePos + 1].step });
                    }
                  }}
                >
                  下一脉冲 <ChevronRight size={14} />
                </Button>
                {pulseDetail && (
                  <div className="ml-auto flex flex-wrap gap-x-3 gap-y-1 text-[11px] tabular-nums text-[var(--text-secondary)]">
                    <span>ΔEs = <strong className="text-[var(--text-primary)]">{formatNum(pulseDetail.metrics.dEsMv, 2)} mV</strong></span>
                    <span>ΔEt = <strong className="text-[var(--text-primary)]">{formatNum(pulseDetail.metrics.dEtMv, 2)} mV</strong></span>
                    <span>R² = <strong className="text-[var(--text-primary)]">{formatNum(pulseDetail.metrics.r2, 4)}</strong></span>
                    <span>D = <strong className="text-[var(--text-primary)]">{formatSci(pulseDetail.metrics.dLi)} cm²/s</strong></span>
                    <span>R_IR = <strong className="text-[var(--text-primary)]">{formatNum(pulseDetail.metrics.rIrOhm, 1)} Ω</strong></span>
                  </div>
                )}
              </div>

              {pulseDetail?.metrics.issueTexts.length ? (
                <div className="rounded-[var(--radius-input)] border border-[color-mix(in_srgb,var(--warning)_40%,var(--divider))] bg-[color-mix(in_srgb,var(--warning)_10%,transparent)] px-2.5 py-1 text-[11px] text-[var(--warning-text)]">
                  诊断提示：{pulseDetail.metrics.issueTexts.join("；")}
                </div>
              ) : null}

              <div className="grid min-h-0 flex-1 grid-cols-1 gap-2 min-[900px]:grid-cols-2">
                <div className="flex min-h-0 flex-col rounded-[var(--radius-input)] border border-[var(--divider)] p-1.5">
                  <div className="px-1.5 pb-1 text-[11px] font-medium text-[var(--text-secondary)]">
                    单脉冲完整电压–时间波形（前静置 → 脉冲 → 后静置）
                  </div>
                  <div className="min-h-0 flex-1">
                    {pulseLoading ? (
                      <div className="flex h-full items-center justify-center text-[12px] text-[var(--text-secondary)]">加载脉冲波形…</div>
                    ) : waveformSeries.length ? (
                      <EcLineChart
                        series={waveformSeries}
                        mode="line"
                        height="100%"
                        xName="相对时间 (s)"
                        y1Name="电压 (V)"
                        paperPreview={paperViewMode}
                        selectedRange={pulseDetail ? [0, pulseDetail.metrics.tauSec] : undefined}
                        exportName={exportSnapshot && activePulse ? `${activePulse.docName}-step${activePulse.step}-Et` : undefined}
                        figureMetadata={figureMetadata}
                      />
                    ) : null}
                  </div>
                </div>
                <div className="flex min-h-0 flex-col rounded-[var(--radius-input)] border border-[var(--divider)] p-1.5">
                  <div className="px-1.5 pb-1 text-[11px] font-medium text-[var(--text-secondary)]">
                    E–√t 线性回归诊断（阴影区为拟合窗口，斜率 {formatSci(pulseDetail?.metrics.slopeVPerSqrtS, 3)} V/s⁰·⁵）
                  </div>
                  <div className="min-h-0 flex-1">
                    {pulseLoading ? (
                      <div className="flex h-full items-center justify-center text-[12px] text-[var(--text-secondary)]">加载拟合曲线…</div>
                    ) : sqrtSeries.length ? (
                      <EcLineChart
                        series={sqrtSeries}
                        mode="lineAndPoints"
                        height="100%"
                        xName="时间平方根 (s^0.5)"
                        y1Name="电压 (V)"
                        paperPreview={paperViewMode}
                        selectedRange={pulseDetail?.sqrtPlot.fitRangeSqrtS}
                        exportName={exportSnapshot && activePulse ? `${activePulse.docName}-step${activePulse.step}-Esqrt` : undefined}
                        figureMetadata={figureMetadata}
                      />
                    ) : null}
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div className="flex h-full min-h-0 flex-col">
              <div className="flex items-center justify-between pb-1.5 text-[11px] text-[var(--text-secondary)]">
                <span>共 {allTableRows.length} 个脉冲（点击任意行进入单脉冲波形诊断）</span>
                <Button kind="ghost" className="h-6 px-2 text-[11px]" disabled={!exportSnapshot} onClick={() => void copyTable()}>
                  复制表格
                </Button>
              </div>
              <div className="min-h-0 flex-1 overflow-auto rounded-[var(--radius-input)] border border-[var(--divider)]">
                <table className="w-full border-collapse text-left text-[11px] tabular-nums">
                  <thead className="sticky top-0 bg-[var(--bg-sidebar)] text-[var(--text-secondary)]">
                    <tr className="border-b border-[var(--divider)]">
                      {multiDoc && <th className="px-2 py-1.5">文件</th>}
                      <th className="px-2 py-1.5">GITT 圈/段</th>
                      <th className="px-2 py-1.5">工步</th>
                      <th className="px-2 py-1.5">状态</th>
                      <th className="px-2 py-1.5">E_ocv (V)</th>
                      <th className="px-2 py-1.5">{axes.label("capacity")}</th>
                      <th className="px-2 py-1.5">ΔEs (mV)</th>
                      <th className="px-2 py-1.5">ΔEt (mV)</th>
                      <th className="px-2 py-1.5">R²</th>
                      <th className="px-2 py-1.5">D_Li+ (cm²/s)</th>
                      <th className="px-2 py-1.5">R_IR (Ω)</th>
                      <th className="px-2 py-1.5">过电位 (mV)</th>
                      <th className="px-2 py-1.5">说明</th>
                    </tr>
                  </thead>
                  <tbody>
                    {allTableRows.map((row) => {
                      const p = row.pulse;
                      const selectedRow = activePulse?.docId === row.docId && activePulse.step === p.step;
                      return (
                        <tr
                          key={`${row.docId}:${row.segmentId}:${p.step}`}
                          className={`cursor-pointer border-b border-[var(--divider)]/60 hover:bg-[var(--hover)] ${selectedRow ? "bg-[var(--selected)]" : ""}`}
                          onClick={() => {
                            setActivePulse({
                              docId: row.docId,
                              docName: row.docName,
                              segmentId: row.segmentId,
                              segmentLabel: row.segmentLabel,
                              step: p.step,
                            });
                            setTab("pulse");
                          }}
                        >
                          {multiDoc && <td className="max-w-32 truncate px-2 py-1">{row.docName}</td>}
                          <td className="whitespace-nowrap px-2 py-1">{row.segmentLabel}</td>
                          <td className="px-2 py-1">{p.step}</td>
                          <td className="px-2 py-1">
                            {p.valid ? (
                              <span className="rounded bg-[color-mix(in_srgb,var(--success)_14%,transparent)] px-1.5 py-0.5 text-[11px] text-[var(--success)]">有效</span>
                            ) : (
                              <span className="rounded bg-[color-mix(in_srgb,var(--warning)_14%,transparent)] px-1.5 py-0.5 text-[11px] text-[var(--warning-text)]">已过滤</span>
                            )}
                          </td>
                          <td className="px-2 py-1">{formatNum(p.eOcvV, 4)}</td>
                          <td className="px-2 py-1">{formatNum(axes.capacity(p), 2)}</td>
                          <td className="px-2 py-1">{formatNum(p.dEsMv, 2)}</td>
                          <td className="px-2 py-1">{formatNum(p.dEtMv, 2)}</td>
                          <td className="px-2 py-1">{formatNum(p.r2, 4)}</td>
                          <td className="px-2 py-1 font-medium">{formatSci(p.dLi)}</td>
                          <td className="px-2 py-1">{formatNum(p.rIrOhm, 1)}</td>
                          <td className="px-2 py-1">{formatNum(p.overpotentialMv, 1)}</td>
                          <td className="max-w-56 truncate px-2 py-1 text-[var(--text-secondary)]" title={p.issueTexts.join("；")}>
                            {p.issueTexts.join("；") || "—"}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </main>

      <EcInspectorDrawer
        viewKey="gitt"
        styleConfig={{ paletteMode: "categorical", hasY2: tab === "diffusion" && plotLayout === "overlay" && showQocv }}
        analysisContent={gittAnalysisContent}
        focusedCex={primary}
        onEditMass={onEditMass}
        onOpenWorkInfo={onOpenWorkInfo}
      />
    </div>
  );
}
