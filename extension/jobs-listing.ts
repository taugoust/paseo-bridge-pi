import { randomUUID } from "node:crypto";

type JobsPage = { revision: string; items: Array<{ jobId: string; status: string }> };
type JobsListing = {
  revision: string;
  generation: number;
  first: JobsPage;
  tabs: Map<string, string | undefined>;
};

/** Adds the terminal tab of each running job to a jobs page. A tab can change while the job
 * list does not, so each listing (service and page size) remembers the tabs it published on
 * every page of its revision. When a published tab changes, the listing gets a new token, and
 * an unchanged list is answered with the full first page so the reader reads every page again. */
export function createJobsListing(terminal: (jobId: string) => string | undefined) {
  const listings = new WeakMap<object, Map<unknown, JobsListing>>();
  // Tokens never repeat, so a reader holding an older view's token always gets a full page.
  const instance = randomUUID();
  let generations = 0;
  const token = (listing: JobsListing) => `${listing.revision}#${instance}:${listing.generation}`;
  return async (
    service: object,
    input: { limit?: number; cursor?: string; previousRevision?: string },
    list: (previousRevision?: string) => Promise<JobsPage | { unchanged: true; revision: string }>,
  ) => {
    if (!listings.has(service)) listings.set(service, new Map());
    const byLimit = listings.get(service)!;
    let listing = byLimit.get(input.limit);
    const current = listing && input.previousRevision === token(listing);
    const reply = await list(current && input.cursor === undefined ? listing!.revision : undefined);
    let changed = false;
    const publish = (jobId: string, tab: string | undefined) => {
      if (listing!.tabs.has(jobId) && listing!.tabs.get(jobId) !== tab) changed = true;
      listing!.tabs.set(jobId, tab);
    };
    let page: JobsPage;
    if ("unchanged" in reply) {
      for (const jobId of listing!.tabs.keys()) publish(jobId, terminal(jobId));
      // A concurrent request may already have published a change this reader has not seen.
      if (!changed && token(listing!) === input.previousRevision)
        return { unchanged: true, revision: input.previousRevision };
      page = listing!.first;
    } else page = reply;
    if (input.cursor === undefined && page.revision !== listing?.revision) {
      listing = {
        revision: page.revision,
        generation: ++generations,
        first: page,
        tabs: new Map(),
      };
      byLimit.set(input.limit, listing);
    }
    const own = listing?.revision === page.revision;
    const items = page.items.map((item) => {
      if (!["starting", "running"].includes(item.status)) return item;
      const terminalId = terminal(item.jobId);
      if (own) publish(item.jobId, terminalId);
      return { ...item, terminalId };
    });
    if (changed) listing!.generation = ++generations;
    return { ...page, items, ...(own && { revision: token(listing!) }) };
  };
}
