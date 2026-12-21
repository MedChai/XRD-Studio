/** 设置 → 数据同步配置页：同时支持 WebDAV 与 S3 兼容对象存储。 */

import { useEffect, useState } from "react";
import { Button, Segmented } from "../../components/controls";
import { t } from "../../i18n";
import { engineCommand } from "../../services/engine";
import { useProjectStore, useSyncStore, useUiStore } from "../../stores";
import type { SyncConfig, SyncProtocol } from "../../types/engine";

export function SyncSettingsTab() {
  const showToast = useUiStore((s) => s.showToast);
  const projects = useProjectStore((s) => s.projects);
  const syncing = useSyncStore((s) => s.syncing);
  const startSync = useSyncStore((s) => s.startSync);
  const refreshState = useSyncStore((s) => s.refreshState);

  const [loading, setLoading] = useState(true);
  const [protocol, setProtocol] = useState<SyncProtocol>("none");
  const [endpoint, setEndpoint] = useState("");
  const [bucket, setBucket] = useState("");
  const [prefix, setPrefix] = useState("xrd-studio");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [hasPassword, setHasPassword] = useState(false);
  const [region, setRegion] = useState("us-east-1");
  const [pathStyle, setPathStyle] = useState(true);
  const [verifyTls, setVerifyTls] = useState(true);
  const [autoSync, setAutoSync] = useState<"manual" | "startup">("manual");
  const [selectedProjects, setSelectedProjects] = useState<string[]>([]);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    void engineCommand<SyncConfig>("sync.config_get").then((r) => {
      if (!active) return;
      setLoading(false);
      if (!r.ok) return;
      const d = r.data;
      setProtocol(d.protocol);
      setEndpoint(d.endpoint);
      setBucket(d.bucket);
      setPrefix(d.prefix || "xrd-studio");
      setUsername(d.username);
      setHasPassword(d.hasPassword);
      setRegion(d.region || "us-east-1");
      setPathStyle(d.pathStyle);
      setVerifyTls(d.verifyTls);
      setAutoSync(d.autoSync);
      setSelectedProjects(d.selectedProjectUuids ?? []);
    });
    return () => {
      active = false;
    };
  }, []);

  async function testConnection() {
    setTesting(true);
    const r = await engineCommand<{ ok: boolean; repoInitialized: boolean; remoteOps: number }>(
      "sync.test",
      {
        protocol,
        endpoint,
        bucket,
        prefix,
        username,
        password: password || undefined,
        region,
        pathStyle,
        verifyTls,
      },
    );
    setTesting(false);
    if (!r.ok) {
      showToast("error", r.error);
      return;
    }
    showToast("success", t.sync.testOk(r.data.repoInitialized, r.data.remoteOps));
  }

  async function saveConfig(): Promise<boolean> {
    setSaving(true);
    const r = await engineCommand<SyncConfig>("sync.config_set", {
      protocol,
      endpoint,
      bucket,
      prefix,
      username,
      password: password || undefined,
      region,
      pathStyle,
      verifyTls,
      autoSync,
      selectedProjectUuids: selectedProjects,
    });
    setSaving(false);
    if (!r.ok) {
      showToast("error", r.error);
      return false;
    }
    setHasPassword(r.data.hasPassword);
    setPassword("");
    await refreshState();
    showToast("success", t.sync.saved);
    return true;
  }

  function toggleProject(uuid: string) {
    setSelectedProjects((prev) =>
      prev.includes(uuid) ? prev.filter((x) => x !== uuid) : [...prev, uuid],
    );
  }

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center text-[12px] text-[var(--text-tertiary)]">
        加载中…
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col gap-3 overflow-y-auto pr-1">
      <h3 className="text-[17px] font-semibold">{t.sync.title}</h3>

      <label className="flex items-center justify-between gap-2 text-[12px]">
        <span className="text-[var(--text-secondary)]">{t.sync.protocol}</span>
        <Segmented
          value={protocol}
          onChange={(v) => setProtocol(v as SyncProtocol)}
          options={[
            { value: "none", label: t.sync.protoNone },
            { value: "webdav", label: t.sync.protoWebdav },
            { value: "s3", label: t.sync.protoS3 },
          ]}
        />
      </label>

      {protocol !== "none" && (
        <>
          <label className="flex flex-col gap-1 text-[12px]">
            <span className="text-[var(--text-secondary)]">{t.sync.endpoint}</span>
            <input
              value={endpoint}
              onChange={(e) => setEndpoint(e.target.value)}
              placeholder={
                protocol === "s3" ? t.sync.endpointPlaceholderS3 : t.sync.endpointPlaceholderWebdav
              }
              className="rounded-[var(--radius-input)] border border-[var(--divider)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-[12px]"
            />
          </label>

          <div className="grid grid-cols-2 gap-2">
            {protocol === "s3" && (
              <label className="flex flex-col gap-1 text-[12px]">
                <span className="text-[var(--text-secondary)]">{t.sync.bucket}</span>
                <input
                  value={bucket}
                  onChange={(e) => setBucket(e.target.value)}
                  placeholder="xrd-data"
                  className="rounded-[var(--radius-input)] border border-[var(--divider)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-[12px]"
                />
              </label>
            )}
            <label className="flex flex-col gap-1 text-[12px]">
              <span className="text-[var(--text-secondary)]">{t.sync.prefix}</span>
              <input
                value={prefix}
                onChange={(e) => setPrefix(e.target.value)}
                placeholder="xrd-studio"
                className="rounded-[var(--radius-input)] border border-[var(--divider)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-[12px]"
              />
            </label>
            {protocol === "s3" && (
              <label className="flex flex-col gap-1 text-[12px]">
                <span className="text-[var(--text-secondary)]">{t.sync.region}</span>
                <input
                  value={region}
                  onChange={(e) => setRegion(e.target.value)}
                  placeholder="us-east-1"
                  className="rounded-[var(--radius-input)] border border-[var(--divider)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-[12px]"
                />
              </label>
            )}
          </div>

          <div className="grid grid-cols-2 gap-2">
            <label className="flex flex-col gap-1 text-[12px]">
              <span className="text-[var(--text-secondary)]">
                {protocol === "s3" ? t.sync.accessKey : t.sync.username}
              </span>
              <input
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                className="rounded-[var(--radius-input)] border border-[var(--divider)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-[12px]"
              />
            </label>
            <label className="flex flex-col gap-1 text-[12px]">
              <span className="text-[var(--text-secondary)]">
                {protocol === "s3" ? t.sync.secretKey : t.sync.password}
              </span>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={hasPassword ? t.sync.passwordKeepHint : ""}
                className="rounded-[var(--radius-input)] border border-[var(--divider)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-[12px]"
              />
            </label>
          </div>

          {protocol === "s3" && (
            <label className="flex items-center gap-2 text-[11px] text-[var(--text-secondary)]">
              <input
                type="checkbox"
                checked={pathStyle}
                onChange={(e) => setPathStyle(e.target.checked)}
              />
              {t.sync.pathStyle}
            </label>
          )}

          <label className="flex items-center gap-2 text-[11px] text-[var(--text-secondary)]">
            <input
              type="checkbox"
              checked={verifyTls}
              onChange={(e) => setVerifyTls(e.target.checked)}
            />
            {t.sync.verifyTls}
          </label>

          <label className="flex items-center justify-between text-[12px]">
            <span className="text-[var(--text-secondary)]">{t.sync.autoSync}</span>
            <Segmented
              value={autoSync}
              onChange={(v) => setAutoSync(v as "manual" | "startup")}
              options={[
                { value: "manual", label: t.sync.autoManual },
                { value: "startup", label: t.sync.autoStartup },
              ]}
            />
          </label>

          {projects.some((p) => p.uuid) && (
            <div className="flex flex-col gap-1 rounded-[var(--radius-control)] border border-[var(--divider)] bg-[var(--bg-elevated)] p-2">
              <div className="text-[11px] text-[var(--text-tertiary)]">{t.sync.scopeLabel}</div>
              <p className="text-[11px] text-[var(--text-secondary)]">
                {selectedProjects.length ? `已选 ${selectedProjects.length} 个项目` : "当前同步全部项目"}，
                上传和接收均含永久删除。范围外的删除记录会保留到项目纳入同步时。无法确认项目的旧删除记录已隔离。
              </p>
              <div className="flex max-h-20 flex-wrap gap-x-3 gap-y-1 overflow-y-auto">
                {projects.map((p) =>
                  p.uuid ? (
                    <label
                      key={p.uuid}
                      className="flex items-center gap-1.5 text-[11px] text-[var(--text-primary)]"
                    >
                      <input
                        type="checkbox"
                        checked={selectedProjects.includes(p.uuid)}
                        onChange={() => toggleProject(p.uuid!)}
                      />
                      {p.name}
                    </label>
                  ) : null,
                )}
              </div>
            </div>
          )}
        </>
      )}

      <div className="mt-auto flex items-center justify-end gap-2 pt-2">
        {protocol !== "none" && (
          <Button disabled={testing || saving} onClick={() => void testConnection()}>
            {testing ? t.sync.testing : t.sync.testConn}
          </Button>
        )}
        <Button kind="primary" disabled={syncing || saving || testing} onClick={() => void saveConfig()}>
          {saving ? t.sync.saving : t.sync.saveConfig}
        </Button>
        {protocol !== "none" && (
          <Button
            disabled={syncing || saving}
            onClick={() => {
              void saveConfig().then((ok) => {
                if (ok) void startSync(false);
              });
            }}
          >
            {syncing ? t.sync.syncing : t.sync.syncNow}
          </Button>
        )}
      </div>
    </div>
  );
}
