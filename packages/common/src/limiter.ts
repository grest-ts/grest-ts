/** Runs at most `n` tasks at once; the rest wait in order. A finishing task hands its slot straight to the next. */
export function limiter(n: number): <T>(task: () => Promise<T>) => Promise<T> {
    let active = 0;
    const waiting: Array<() => void> = [];
    return async (task) => {
        if (active < n) active++;
        else await new Promise<void>(resolve => waiting.push(resolve));
        try {
            return await task();
        } finally {
            const next = waiting.shift();
            if (next) next();
            else active--;
        }
    };
}
