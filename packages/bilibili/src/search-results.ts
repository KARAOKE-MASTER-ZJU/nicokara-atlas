export function readSearchPage<T>(
  data:
    | { result?: T[]; numPages?: unknown; numResults?: unknown }
    | null
    | undefined,
  page: number,
) {
  const pages = Number(data?.numPages),
    total = Number(data?.numResults);
  const hasPages =
    data?.numPages !== undefined && Number.isInteger(pages) && pages >= 0;
  const hasTotal =
    data?.numResults !== undefined && Number.isInteger(total) && total >= 0;
  const exhausted = (hasPages && page > pages) || (hasTotal && total === 0);
  if (!Array.isArray(data?.result) && !exhausted)
    throw new Error("搜索接口未返回结果列表");
  const rows = data!.result || [];
  return { rows, finished: !rows.length || (hasPages && page >= pages) };
}
