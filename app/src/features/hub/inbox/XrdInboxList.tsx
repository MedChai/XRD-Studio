import type { HubInboxXrdItem, InboxReturn } from "../../../types/hub";
import { jumpToXrdDataset } from "../../echem/open";
import { HUB_COPY } from "../copy";
import { useHubStore } from "../store";
import { useArchiveUndo } from "./archiveUndo";

/** XRD shares the grid and the selection model. Its detail list can have several linked samples. */
export function XrdInboxList({ item, origin }: { item: HubInboxXrdItem; origin: () => InboxReturn }) {
  const links = useHubStore(s => s.xrdLinks);
  const samples = useHubStore(s => s.samples);
  const { unlink } = useArchiveUndo();
  return <>
    <div className="hub-line hub-muted">
      {item.pointCount != null && HUB_COPY.xrd.points(item.pointCount)} · {item.importedAt.slice(0,10)}
      <button className="hub-action" onClick={() => jumpToXrdDataset(item.datasetId, { inbox: origin() })}>{HUB_COPY.xrd.open}</button>
    </div>
    {links.filter(l => l.datasetId === item.datasetId).map(link => <div key={link.id} className="hub-line">
      {HUB_COPY.inbox.cluster.linkedTo(samples.find(s => s.id === link.sampleId)?.name ?? `#${link.sampleId}`)}
      <button className="hub-action" onClick={() => void unlink(link)}>{HUB_COPY.xrd.unlink}</button>
    </div>)}
  </>;
}
