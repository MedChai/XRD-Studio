/** 跨方案引用对照样品弹窗（禁止引用本方案自有样品）。 */

import { useMemo, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Check, Link2, Search, X } from "lucide-react";
import { Button } from "../../components/controls";
import { cn } from "../../components/cn";
import { HUB_COPY } from "./copy";
import { useHubStore } from "./store";
import { useArchiveUndo } from "./inbox/archiveUndo";

export function RefPickerDialog({
  open,
  onOpenChange,
  schemeId,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  schemeId: number;
}) {
  const schemes = useHubStore((s) => s.schemes);
  const samples = useHubStore((s) => s.samples);
  const refs = useHubStore((s) => s.refs);
  const setRef = useHubStore((s) => s.setRef);

  const [query, setQuery] = useState("");
  const [label, setLabel] = useState<string>(HUB_COPY.scheme.refBadgeDefault);
  const [busyId, setBusyId] = useState<number | null>(null);

  const currentRefIds = useMemo(
    () => new Set(refs.filter((r) => r.schemeId === schemeId).map((r) => r.sampleId)),
    [refs, schemeId],
  );

  const candidates = useMemo(() => {
    const q = query.trim().toLowerCase();
    return samples
      .filter((sample) => sample.schemeId !== schemeId)
      .map((sample) => {
        const scheme = schemes.find((sc) => sc.id === sample.schemeId);
        return { sample, schemeName: scheme?.name ?? "未分组", schemeColor: scheme?.color ?? null };
      })
      .filter(
        ({ sample, schemeName }) =>
          !q ||
          sample.name.toLowerCase().includes(q) ||
          sample.formula.toLowerCase().includes(q) ||
          schemeName.toLowerCase().includes(q),
      );
  }, [samples, schemes, schemeId, query]);

  const { removeRef } = useArchiveUndo();
  async function toggle(sampleId: number, currentlyAdded: boolean) {
    if (busyId != null) return;
    setBusyId(sampleId);
    try {
      const ref = refs.find(r => r.schemeId === schemeId && r.sampleId === sampleId);
      if (currentlyAdded && ref) {
        await removeRef(ref, samples.find(s => s.id === sampleId)?.name ?? "");
        onOpenChange(false);
      } else {
        await setRef({ schemeId, sampleId, active: true, refLabel: label.trim() || HUB_COPY.scheme.refBadgeDefault });
      }
    } finally { setBusyId(null); }
  }

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/25 backdrop-blur-[2px]" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 flex max-h-[78vh] w-[460px] -translate-x-1/2 -translate-y-1/2 flex-col rounded-[var(--radius-dialog)] border border-[var(--divider)] bg-[var(--bg-panel)] p-5 shadow-[var(--shadow-dialog)]">
          <div className="flex items-start justify-between gap-2">
            <div>
              <Dialog.Title className="flex items-center gap-2 text-[16px] font-semibold text-[var(--text-primary)]">
                <Link2 size={16} className="text-[var(--accent)]" />
                {HUB_COPY.refPicker.title}
              </Dialog.Title>
              <Dialog.Description className="mt-1 text-[12px] text-[var(--text-secondary)]">
                {HUB_COPY.refPicker.subtitle}
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <button
                type="button"
                className="tr rounded-[var(--radius-control)] p-1 text-[var(--text-tertiary)] hover:bg-[var(--hover)] hover:text-[var(--text-primary)]"
              >
                <X size={15} />
              </button>
            </Dialog.Close>
          </div>

          <div className="mt-4 flex flex-col gap-2.5">
            <label className="flex items-center gap-2 text-[12px] text-[var(--text-secondary)]">
              <span className="shrink-0">{HUB_COPY.refPicker.labelInput}</span>
              <input
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder={HUB_COPY.refPicker.labelPlaceholder}
                className="flex-1 rounded-[var(--radius-input)] border border-[var(--divider)] bg-[var(--bg-app)] px-2.5 py-1 text-[12px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
              />
            </label>
            <div className="flex items-center gap-1.5 rounded-[var(--radius-input)] border border-[var(--divider)] bg-[var(--bg-app)] px-2.5 py-1.5">
              <Search size={13} className="text-[var(--text-tertiary)]" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={HUB_COPY.refPicker.searchPlaceholder}
                className="w-full bg-transparent text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none"
              />
            </div>
          </div>

          <div className="mt-3 min-h-[160px] flex-1 overflow-y-auto rounded-[var(--radius-panel)] border border-[var(--divider)] bg-[var(--bg-app)] p-1.5">
            {candidates.length === 0 ? (
              <div className="px-3 py-8 text-center text-[12px] text-[var(--text-tertiary)]">
                {HUB_COPY.refPicker.empty}
              </div>
            ) : (
              candidates.map(({ sample, schemeName, schemeColor }) => {
                const added = currentRefIds.has(sample.id);
                return (
                  <div
                    key={sample.id}
                    className="tr flex items-center gap-2.5 rounded-[var(--radius-card)] px-2.5 py-2 hover:bg-[var(--hover)]"
                  >
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: sample.color ?? schemeColor ?? "var(--accent)" }}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[13px] font-medium text-[var(--text-primary)]">
                        {sample.name}
                      </div>
                      <div className="truncate text-[11px] text-[var(--text-tertiary)]">
                        {schemeName}
                        {sample.formula ? ` · ${sample.formula}` : ""}
                      </div>
                    </div>
                    <Button
                      kind={added ? "secondary" : "primary"}
                      disabled={busyId != null}
                      onClick={() => void toggle(sample.id, added)}
                      className={cn("h-7 px-2.5 text-[12px]", added && "text-[var(--success)]")}
                    >
                      {added ? (
                        <>
                          <Check size={12} /> {HUB_COPY.scheme.refRemove}
                        </>
                      ) : (
                        HUB_COPY.refPicker.add
                      )}
                    </Button>
                  </div>
                );
              })
            )}
          </div>

          <div className="mt-4 flex justify-end">
            <Button onClick={() => onOpenChange(false)}>{HUB_COPY.sample.save}</Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
