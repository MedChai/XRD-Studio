import { useState } from "react";
import { ExternalLink } from "lucide-react";
import { Button, Segmented } from "../../components/controls";
import { t } from "../../i18n";
import { normalizeMirrorPrefix } from "./updatePolicy";
import { useUpdateStore } from "./updateStore";

export function UpdateSettings() {
  const {
    currentVersion, prefs, setFrequency, setMirrorPrefix, status, available,
    checkForUpdates, setDialogOpen, openManualDownload,
  } = useUpdateStore();
  const [input, setInput] = useState(prefs.mirrorPrefix);
  const mirror = normalizeMirrorPrefix(input);
  const invalid = !!input.trim() && !mirror.startsWith("https://");
  const checking = status === "checking";
  const u = t.update;
  const showVersion = available && status === "available";
  function saveMirror() {
    if (invalid) return;
    setMirrorPrefix(mirror);
    setInput(mirror);
  }
  return (
    <section className="flex flex-col gap-3 text-[13px]">
      <div className="flex items-center justify-between gap-2">
        <div>
          <div>{u.current(currentVersion)} · {u.status[status]}</div>
          <div className="mt-1 text-[12px] text-[var(--text-tertiary)]">
            {prefs.lastCheckedAt == null ? u.never : u.last(new Date(prefs.lastCheckedAt).toLocaleString())}
          </div>
        </div>
        <Button kind="primary" disabled={checking || invalid} onClick={() => {
          if (useUpdateStore.getState().status === "available") setDialogOpen(true);
          else void checkForUpdates();
        }}>{showVersion ? u.view(available.version) : u.check}</Button>
      </div>
      <div className="flex items-center justify-between border-t border-[var(--divider)] pt-3">
        {u.frequency}
        <Segmented value={prefs.frequency} onChange={setFrequency} options={[
          { value: "daily", label: u.daily }, { value: "startup", label: u.startup }, { value: "manual", label: u.manual },
        ]} />
      </div>
      <div>
        <label htmlFor="update-mirror">{u.mirror}</label>
        <div className="my-1 flex gap-2">
          <input id="update-mirror" type="url" placeholder="https://gh-proxy.com/" disabled={checking}
            className="h-7 min-w-0 flex-1 rounded-[var(--radius-control)] border border-[var(--divider)] bg-[var(--bg-elevated)] px-2"
            value={input} aria-invalid={invalid} onChange={(e) => setInput(e.target.value)} onBlur={saveMirror}
            onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} />
          <Button disabled={checking} onClick={() => { setInput(""); setMirrorPrefix(""); }}>{u.clear}</Button>
        </div>
        <div className={`text-[12px] leading-5 ${invalid ? "text-[var(--danger)]" : "text-[var(--text-tertiary)]"}`}>
          {invalid ? u.invalidMirror : u.mirrorHint}
        </div>
      </div>
      <button className="flex items-center gap-1 self-start text-[var(--accent)] hover:underline" onClick={openManualDownload}>
        {u.releases} <ExternalLink size={13} />
      </button>
    </section>
  );
}
