/** 总样品库 IPC 封装（蓝图 §3.1 全部 hub.* 命令）。 */

import { engineCommand } from "./engine";
import type { EngineResponse } from "../types/engine";
import type {
  HubLocation, LocationTarget,
  HubLinkByFilesInput,
  HubLinkByFilesResult,
  HubIgnoreByFilesInput,
  HubIgnoreByFilesResult,
  HubCreateAndLinkInput,
  HubCreateAndLinkResult,
  HubBatchCreateInput,
  HubBatchCreateResult,
  HubUndoBatchInput,
  HubUndoBatchResult,
  HubUndoOp,
  HubEcLink,
  HubEcLinkInput,
  HubEcRole,
  HubInboxIgnore,
  HubInboxIgnoreInput,
  HubInboxPayload,
  HubLoadPayload,
  HubSample,
  HubScheme,
  HubSchemeSampleRef,
  HubUnlinkedCountPayload,
  HubXrdLink,
  HubXrdRole,
} from "../types/hub";

export function hubLocations(target: LocationTarget) {
  return engineCommand<{ locations: HubLocation[] }>("hub.locations", { ...target });
}

export function hubLoad(params: { rootId?: number | null } = {}): Promise<EngineResponse<HubLoadPayload>> {
  return engineCommand<HubLoadPayload>("hub.load", params);
}

export function hubEcLinkByFiles(params: HubLinkByFilesInput): Promise<EngineResponse<HubLinkByFilesResult>> {
  return engineCommand<HubLinkByFilesResult>("hub.ec_link_by_files", { ...params });
}

export function hubInboxIgnoreByFiles(params: HubIgnoreByFilesInput): Promise<EngineResponse<HubIgnoreByFilesResult>> {
  return engineCommand<HubIgnoreByFilesResult>("hub.inbox_ignore_by_files", { ...params });
}

export function hubCreateAndLink(params: HubCreateAndLinkInput): Promise<EngineResponse<HubCreateAndLinkResult>> {
  return engineCommand<HubCreateAndLinkResult>("hub.create_and_link", { ...params });
}

export function hubBatchCreateAndLink(params: HubBatchCreateInput): Promise<EngineResponse<HubBatchCreateResult>> {
  return engineCommand<HubBatchCreateResult>("hub.batch_create_and_link", { ...params });
}

export function hubUndoBatch(params: HubUndoBatchInput): Promise<EngineResponse<HubUndoBatchResult>> {
  return engineCommand<HubUndoBatchResult>("hub.undo_batch", { ...params });
}

export function hubSchemeSave(params: {
  id?: number | null;
  name: string;
  color?: string | null;
  note?: string;
  sortOrder?: number;
}): Promise<EngineResponse<{ scheme: HubScheme }>> {
  return engineCommand<{ scheme: HubScheme }>("hub.scheme_save", params);
}

export function hubSchemeDelete(params: {
  id: number;
}): Promise<EngineResponse<{ deletedId: number; deletedSamples: number }>> {
  return engineCommand<{ deletedId: number; deletedSamples: number }>("hub.scheme_delete", params);
}

export function hubSchemeReorder(params: {
  schemeIds: number[];
}): Promise<EngineResponse<{ ok: true }>> {
  return engineCommand<{ ok: true }>("hub.scheme_reorder", params);
}

export function hubSampleSave(params: {
  id?: number | null;
  schemeId: number;
  name: string;
  formula?: string;
  processNote?: string;
  color?: string | null;
  sortOrder?: number;
}): Promise<EngineResponse<{ sample: HubSample }>> {
  return engineCommand<{ sample: HubSample }>("hub.sample_save", params);
}

export function hubSampleDelete(params: {
  id: number;
}): Promise<EngineResponse<{ deletedId: number }>> {
  return engineCommand<{ deletedId: number }>("hub.sample_delete", params);
}

export function hubSampleMove(params: {
  id: number;
  targetSchemeId: number;
}): Promise<EngineResponse<{ sample: HubSample }>> {
  return engineCommand<{ sample: HubSample }>("hub.sample_move", params);
}

export function hubRefSet(params: {
  schemeId: number;
  sampleId: number;
  active: boolean;
  refLabel?: string;
}): Promise<EngineResponse<{ refs: HubSchemeSampleRef[] }>> {
  return engineCommand<{ refs: HubSchemeSampleRef[] }>("hub.ref_set", params);
}

export function hubXrdLink(params: {
  sampleId: number;
  datasetIds: number[];
  role?: HubXrdRole;
  setPrimary?: boolean;
  skipExisting?: boolean;
}): Promise<EngineResponse<{ links: HubXrdLink[]; undoOps: HubUndoOp[] }>> {
  return engineCommand<{ links: HubXrdLink[]; undoOps: HubUndoOp[] }>("hub.xrd_link", params);
}

export function hubXrdUpdate(params: {
  id: number;
  role?: HubXrdRole;
  isPrimary?: boolean;
  note?: string;
}): Promise<EngineResponse<{ link: HubXrdLink }>> {
  return engineCommand<{ link: HubXrdLink }>("hub.xrd_update", params);
}

export function hubXrdUnlink(params: {
  sampleId: number;
  datasetId: number;
}): Promise<EngineResponse<{ removed: boolean }>> {
  return engineCommand<{ removed: boolean }>("hub.xrd_unlink", params);
}

export function hubEcLink(params: {
  sampleId: number;
  rootId?: number | null;
  items: HubEcLinkInput[];
  hydrate?: boolean;
}): Promise<EngineResponse<{ links?: HubEcLink[]; evictedFromSamples: number[]; undoOps: HubUndoOp[] }>> {
  return engineCommand<{ links?: HubEcLink[]; evictedFromSamples: number[]; undoOps: HubUndoOp[] }>("hub.ec_link", params);
}

export function hubEcUpdate(params: {
  digest: string;
  rootId?: number | null;
  role?: HubEcRole;
  isPrimary?: boolean;
  note?: string;
}): Promise<EngineResponse<{ link: HubEcLink }>> {
  return engineCommand<{ link: HubEcLink }>("hub.ec_update", params);
}

export function hubEcUnlink(params: {
  digest: string;
}): Promise<EngineResponse<{ removed: boolean }>> {
  return engineCommand<{ removed: boolean }>("hub.ec_unlink", params);
}

export function hubInboxIgnore(params: {
  rootId?: number | null;
  items: HubInboxIgnoreInput[];
}): Promise<EngineResponse<{ ignored: HubInboxIgnore[]; skippedLinked: string[]; undoOps: HubUndoOp[] }>> {
  return engineCommand<{ ignored: HubInboxIgnore[]; skippedLinked: string[]; undoOps: HubUndoOp[] }>("hub.inbox_ignore", params);
}

export function hubInboxRestore(params: {
  itemKeys: string[];
}): Promise<EngineResponse<{ restored: string[]; undoOps: HubUndoOp[] }>> {
  return engineCommand<{ restored: string[]; undoOps: HubUndoOp[] }>("hub.inbox_restore", params);
}

export function hubInboxLoad(params: {
  rootId?: number | null;
  scopeKey?: string;
  scopeKeys?: string[];
  directKeys?: string[];
}): Promise<EngineResponse<HubInboxPayload>> {
  return engineCommand<HubInboxPayload>("hub.inbox_load", params);
}

export function hubUnlinkedCount(params: {
  rootId?: number | null;
  scopeKey?: string;
  scopeKeys?: string[];
  directKeys?: string[];
}): Promise<EngineResponse<HubUnlinkedCountPayload>> {
  return engineCommand<HubUnlinkedCountPayload>("hub.unlinked_count", params);
}
