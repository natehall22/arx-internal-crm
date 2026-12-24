/**
 * How many rows a Today queue lists. The page lists a few; the "Fix it" check must find ONE item even when newer ones pushed it
 * past the cut, so it runs the same loader with a wide cap (lib/today-needs-server.ts). Server only.
 */
import { AsyncLocalStorage } from 'async_hooks'

const wide = new AsyncLocalStorage<true>()
const EVERY = 1000

export const listCap = (usual: number): number => (wide.getStore() ? EVERY : usual)
export const withEveryRow = <T>(run: () => Promise<T>): Promise<T> => wide.run(true, run)
