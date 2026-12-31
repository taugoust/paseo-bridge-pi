/** Removes descriptors whose socket is gone or refuses. Resolves to how many it removed. */
export function pruneOrphanDescriptors(baseDir: string): Promise<number>;
