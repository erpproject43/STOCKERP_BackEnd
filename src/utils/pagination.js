import { ApiError } from "./errors.js";

export function getPagination(query) {
  const requestedPage = Number(query.page ?? 1);
  const requestedPageSize = Number(query.pageSize ?? 20);
  if (!Number.isInteger(requestedPage) || requestedPage < 1 || !Number.isInteger(requestedPageSize) || requestedPageSize < 1) {
    throw new ApiError(400, "INVALID_PAGINATION", "Page and pageSize must be integers.");
  }
  const page = requestedPage;
  const pageSize = Math.min(100, requestedPageSize);
  return { page, pageSize, skip: (page - 1) * pageSize };
}

export function paginationResult(page, pageSize, total) {
  return { page, pageSize, total, pages: Math.ceil(total / pageSize) };
}
