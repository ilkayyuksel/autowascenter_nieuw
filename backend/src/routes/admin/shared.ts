/** Small helpers shared by the admin route files (F3.2). */
/** The fields that were actually sent: `undefined` (absent) is dropped, `null` is kept. */
export function defined<T extends object>(value: T): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as {
    [K in keyof T]?: Exclude<T[K], undefined>;
  };
}
