import type { HubLinkByFilesInput, HubLinkConflict } from "../../types/hub";

export type AssignFile = { fileId: number; digest: string };
export function assignmentBatch(files: readonly AssignFile[], rootId: number, sampleId: number,
  conflicts: HubLinkConflict[], decision: "check" | "skip" | "confirm"): HubLinkByFilesInput {
  const owners = Object.fromEntries(conflicts.map(c => [c.digest, c.currentSampleId]));
  const batch = files.filter(f => decision !== "skip" || owners[f.digest] == null);
  return {
    sampleId, rootId, fileIds: batch.map(f => f.fileId),
    expectedDigests: Object.fromEntries(batch.map(f => [f.fileId, f.digest])),
    overwriteExisting: decision === "confirm",
    confirmedOwners: Object.fromEntries(batch.filter(f => owners[f.digest] != null).map(f => [f.fileId, owners[f.digest]])),
  };
}
