import type { ReactNode } from "react";

export function Panel({
  title,
  children,
  aside,
}: {
  title: string;
  children: ReactNode;
  aside?: ReactNode;
}) {
  return (
    <section className="flex w-full min-w-0 flex-col rounded-lg border border-stone-800 bg-stone-900/75">
      <header className="flex items-center justify-between gap-3 border-b border-stone-800 px-4 py-3">
        <h2 className="text-sm font-semibold tracking-wide text-stone-100">
          {title}
        </h2>
        {aside}
      </header>
      <div className="min-w-0 flex-1 p-4">{children}</div>
    </section>
  );
}
