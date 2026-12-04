import { useState } from "react";

export default function Pagination({ page, pageCount, onChange, label = "Pagination", disabled = false }) {
  if (pageCount <= 1) return null;
  const start = Math.max(1, Math.min(page - 2, pageCount - 4));
  const end = Math.min(pageCount, start + 4);

  return <nav className="pagination" aria-label={label}>
    <button type="button" aria-label="Previous page" disabled={disabled || page <= 1} onClick={() => onChange(page - 1)}>&lt;</button>
    {start > 1 && <span aria-hidden="true">…</span>}
    {Array.from({ length: end - start + 1 }, (_, index) => {
      const number = start + index;
      return <button type="button" key={number} aria-label={`Page ${number}`}
        disabled={disabled}
        aria-current={number === page ? "page" : undefined}
        onClick={() => number !== page && onChange(number)}>{number}</button>;
    })}
    {end < pageCount && <span aria-hidden="true">…</span>}
    <button type="button" aria-label="Next page" disabled={disabled || page >= pageCount} onClick={() => onChange(page + 1)}>&gt;</button>
  </nav>;
}

export function PagedList({ rows, children, label, pageSize = 20 }) {
  const [selected, setSelected] = useState(1);
  const pageCount = Math.ceil(rows.length / pageSize);
  const page = Math.min(selected, Math.max(1, pageCount));
  const first = (page - 1) * pageSize;

  return <>
    {children(rows.slice(first, first + pageSize))}
    <Pagination page={page} pageCount={pageCount} onChange={setSelected} label={label} />
  </>;
}
