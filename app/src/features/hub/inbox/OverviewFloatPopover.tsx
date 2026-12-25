import * as Popover from "@radix-ui/react-popover";
import { ChevronDown, ChevronUp, Folder } from "lucide-react";
import { useMemo, type CSSProperties } from "react";
import { CapsuleIsland } from "../../../components/CapsuleIsland";
import {
  formatScopeDetailList,
  formatScopeLabel,
  hasExplicitMultiScope,
} from "../../echem/overview/scopeTree";
import { HUB_COPY, hubText as t } from "../copy";
import { useHubStore } from "../store";
import { pendingLedger, type InboxCategory, type Pack, type TestType } from "./model";
import { PrescreenBanner } from "./PrescreenBanner";

const tests = { all: t.allTypes, cycling: HUB_COPY.ec.groups.cycling, rate_test: t.rate, gitt: HUB_COPY.ec.groups.gitt,
  standalone_activation: HUB_COPY.ec.groups.activation };
const shortName = (text: string) => text.split(/[\\/]/).filter(Boolean).pop() || text;

export interface OverviewProps {
  packs: Pack[];
  visible: string[];
  category: InboxCategory;
  onCategory: (value: InboxCategory) => void;
  test: TestType;
  onTest: (value: TestType) => void;
  busy: boolean;
  onlyNew?: boolean;
}

export function OverviewFloatPopover({ packs, visible, category, onCategory, test, onTest, busy, onlyNew = false }: OverviewProps) {
  const inbox = useHubStore(s => s.inbox);
  const inboxScopeKey = useHubStore(s => s.inboxScopeKey);
  const inboxScopeKeys = useHubStore(s => s.inboxScopeKeys);
  const inboxDirectKeys = useHubStore(s => s.inboxDirectKeys);
  const ec = useHubStore(s => s.inboxPool === "ec");
  const pending = useHubStore(s => s.inboxState === "pending");
  const search = useHubStore(s => s.inboxSearch);
  const { clearInboxScope, setInboxState } = useHubStore.getState();
  const ledger = useMemo(() => pendingLedger(packs), [packs]);
  const counts = inbox?.counts;
  const linked = (ec ? counts?.ecLinked : counts?.xrdLinked) ?? 0;
  const waiting = (ec ? counts?.ecPending : counts?.xrdPending) ?? 0;
  const total = linked + waiting;
  const percent = total ? Math.round(100 * linked / total) : 0;
  const hasScoped = Boolean(inboxScopeKey) || hasExplicitMultiScope({ scopeKeys: inboxScopeKeys, directKeys: inboxDirectKeys });
  const scopeLabel = hasScoped
    ? formatScopeLabel({ scopeKey: inboxScopeKey, scopeName: "", scopeKeys: inboxScopeKeys, directKeys: inboxDirectKeys })
    : shortName(inbox?.rootPath || "整个总文件夹");
  const scopeTitle = hasScoped
    ? formatScopeDetailList({ scopeKey: inboxScopeKey, scopeName: "", scopeKeys: inboxScopeKeys, directKeys: inboxDirectKeys }).join("\n")
    : (inbox?.rootPath || "整个总文件夹");
  const filtered = category !== "all" || test !== "all" || onlyNew;
  return <CapsuleIsland size="sm" className="hub-pill hub-overview" data-filtered={filtered}>
    <Popover.Root>
      <Popover.Trigger className="hub-overview-trigger tabular" title={t.filters}>
        {ec ? <>
          <span aria-hidden className="hub-ring" style={{ "--pct": `${percent}%` } as CSSProperties}/>
          <strong>{percent}%</strong>
          {pending && <span className="hub-wide">{t.valid} {ledger.files.valid.length} · {t.issue} {ledger.issues}</span>}
        </> : <span>{HUB_COPY.inbox.states.pending} {waiting}</span>}
        <ChevronDown size={13}/>
      </Popover.Trigger>
      <Popover.Portal><Popover.Content side="bottom" align="start" sideOffset={8} collisionPadding={12}
        aria-label={t.filters} className="capsule-popover hub-overview-panel tabular capsule-dock-enter-top">
        <div className="hub-progress" title={t.progressNote}>
          <div className="hub-line justify-between"><strong className="text-base">{percent}%</strong><span>{t.linkedProgress(linked, total)}</span></div>
          <div className="hub-track"><div style={{ width: `${percent}%` }}/></div>
          {ec && counts && <p className="hub-muted mt-1.5 text-[11px]">{t.pendingCopies(counts.ecPhysicalPending, counts.ecShaDupSkipped)}</p>}
        </div>
        {ec && pending ? <section>
          <div className="hub-line hub-muted mb-1 justify-between text-[11px]">
            {search.trim() || test !== "all" || onlyNew ? t.inRange : t.pendingList}<span>{onlyNew ? "仅看新加入 · " : ""}{t.currentView} {t.count(visible.length)}</span>
          </div>
          <PrescreenBanner {...{ ledger, category, onCategory, visible, busy }}/>
        </section> : <button className="hub-action justify-between" onClick={() => setInboxState("pending")}>{t.pendingAll} {waiting}</button>}
        {ec && <section>
          <h4 className="hub-muted mb-1 text-[11px]">{t.programType}</h4>
          <div className="flex flex-wrap gap-1">
            {(Object.keys(tests) as TestType[]).map(value => <button key={value} className="hub-chip" aria-pressed={test === value}
              onClick={() => onTest(value)}>{tests[value]}</button>)}
          </div>
        </section>}
        <div className="hub-line hub-muted border-t border-[var(--divider)] pt-2 text-[11px]">
          {ec && scopeLabel && <><Folder size={13} className="shrink-0"/><span className="truncate" title={scopeTitle}>{scopeLabel}</span></>}
          {ec && hasScoped && <button className="shrink-0 text-[var(--accent)]" onClick={clearInboxScope}>{HUB_COPY.inbox.cluster.clearScope}</button>}
          <Popover.Close className="hub-action ml-auto">{t.collapse}<ChevronUp size={12}/></Popover.Close>
        </div>
      </Popover.Content></Popover.Portal>
    </Popover.Root>
  </CapsuleIsland>;
}
