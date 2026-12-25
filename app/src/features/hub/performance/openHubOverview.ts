import type { HubEcRole, HubSample, HubViewTab } from "../../../types/hub";
import { useSelectionStore } from "../../../stores";
import type { ChangeFilter, OverviewTarget, ProgramTypeFilter } from "../../echem/overview/model";
import { useHubStore } from "../store";
import type { SlimEntryKind, SlimTestFilter } from "./slimOverviewModel";

export interface HubOverviewJumpOptions {
  entry?: SlimEntryKind;
  sample?: HubSample;
  schemeId?: number;
  schemeName?: string;
  role?: Exclude<HubEcRole, "auto">;
  program?: ProgramTypeFilter;
  testFilter?: SlimTestFilter;
  changeFilter?: ChangeFilter;
  newDataPreview?: boolean;
  returnTab?: HubViewTab;
  focusFileId?: number | null;
  bucketId?: string;
  scopeTarget?: OverviewTarget | null;
  persistScope?: boolean;
}

function mapRoleOrProgramToTest(opts: HubOverviewJumpOptions): SlimTestFilter | undefined {
  if (opts.testFilter) return opts.testFilter;
  if (opts.role === "cv") return "cv";
  if (opts.role === "eis") return "eis";
  if (opts.role === "cycling" || opts.program === "cycling") return "cycling";
  if (opts.role === "rate_test" || opts.program === "rate_test") return "rate_test";
  if (opts.role === "gitt" || opts.program === "gitt") return "gitt";
  if (opts.role === "activation" || opts.program === "standalone_activation" || opts.program === "special_activation") return "activation";
  if (opts.role === "other" || opts.program === "unknown") return "other";
  return undefined;
}

/** 统一跳转至总样品库「性能总览」页签（消灭两套总览页面打架）。 */
export function openHubOverview(opts: HubOverviewJumpOptions = {}) {
  const hub = useHubStore.getState();
  const sel = useSelectionStore.getState();
  // 每次正常进入总览都退出「仅看新加入」，避免旧筛选残留；「去收件箱归类」按钮在 openInbox 之后单独开启。
  if (hub.inboxOnlyNew) hub.setInboxOnlyNew(false);
  const prevTab = opts.returnTab ?? (hub.viewTab === "overview" ? "overview" : hub.viewTab);

  if (opts.scopeTarget) {
    hub.applyScope(opts.scopeTarget, { persist: opts.persistScope !== false });
  }

  const entry: SlimEntryKind =
    opts.entry
      ?? (opts.sample ? "archive" : opts.schemeId != null ? "scheme" : "hub");

  const isNewData = Boolean(opts.newDataPreview || opts.changeFilter === "new_or_updated" || opts.changeFilter === "new" || opts.changeFilter === "updated");

  hub.openOverview({
    entry,
    sampleId: opts.sample?.id ?? null,
    schemeId: opts.schemeId ?? null,
    testFilter: mapRoleOrProgramToTest(opts),
    newDataPreview: isNewData,
    newDataTab: opts.changeFilter === "new" ? "new" : opts.changeFilter === "updated" ? "updated" : "all",
    newDataReturnTab: isNewData ? prevTab : undefined,
    focusFileId: opts.focusFileId ?? null,
    bucketId: opts.bucketId ?? null,
  });

  sel.selectHub();
}
