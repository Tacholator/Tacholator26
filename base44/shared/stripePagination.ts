export interface StripePaginationResult {
  ok: boolean;
  items: any[];
  reason: string | null;
}

export async function collectStripePages(
  fetchPage: (cursor?: string) => Promise<any>,
  maxPages = 20
): Promise<StripePaginationResult> {
  const fail = (reason: string): StripePaginationResult => ({
    ok: false,
    items: [],
    reason
  });

  if (
    typeof fetchPage !== 'function' ||
    !Number.isInteger(maxPages) ||
    maxPages < 1 ||
    maxPages > 100
  ) {
    return fail('invalid_pagination_configuration');
  }

  const items: any[] = [];
  const seenIds = new Set<string>();
  let cursor: string | undefined;

  for (let page = 0; page < maxPages; page++) {
    let response;

    try {
      response = await fetchPage(cursor);
    } catch {
      return fail('stripe_request_failed');
    }

    if (
      !response ||
      !Array.isArray(response.data) ||
      typeof response.has_more !== 'boolean'
    ) {
      return fail('invalid_stripe_page');
    }

    for (const item of response.data) {
      if (
        !item ||
        typeof item.id !== 'string' ||
        !item.id.trim()
      ) {
        return fail('invalid_stripe_item');
      }

      if (seenIds.has(item.id)) {
        return fail('duplicate_stripe_item');
      }

      seenIds.add(item.id);
      items.push(item);
    }

    if (!response.has_more) {
      return {
        ok: true,
        items,
        reason: null
      };
    }

    if (response.data.length === 0) {
      return fail('missing_pagination_cursor');
    }

    const nextCursor =
      response.data[response.data.length - 1].id;

    if (nextCursor === cursor) {
      return fail('repeated_pagination_cursor');
    }

    cursor = nextCursor;
  }

  return fail('stripe_page_limit_exceeded');
}