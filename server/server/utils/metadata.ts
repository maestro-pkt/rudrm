// Creator-supplied tag:value notes stored with a content item.
export const MAX_METADATA = 50;
export const MAX_TAG = 100;
export const MAX_VALUE = 1000;

export function validateMetadata(input: unknown): { tag: string; value: string }[] {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) throw new Error("metadata must be a list of tag/value pairs");
  if (input.length > MAX_METADATA) throw new Error(`metadata has at most ${MAX_METADATA} entries`);
  return input.map((e) => {
    const tag = typeof e?.tag === "string" ? e.tag.trim() : "";
    const value = typeof e?.value === "string" ? e.value.trim() : "";
    if (!tag) throw new Error("every metadata entry needs a tag");
    if (tag.length > MAX_TAG) throw new Error(`metadata tags are at most ${MAX_TAG} characters`);
    if (value.length > MAX_VALUE) throw new Error(`metadata values are at most ${MAX_VALUE} characters`);
    return { tag, value };
  });
}
