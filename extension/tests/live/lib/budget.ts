/** Messages a run may send per site (usage limits). */

export class BudgetExceeded extends Error {
  constructor(site: string, limit: number) {
    super(`message budget of ${limit.toString()} for ${site} used up`);
    this.name = 'BudgetExceeded';
  }
}

export class Budget {
  private readonly used = new Map<string, number>();

  readonly limit: number;

  constructor(limit: number) {
    this.limit = limit;
  }

  /** Counts one message for `site`; throws once the budget is used up. */
  take(site: string): void {
    const next = (this.used.get(site) ?? 0) + 1;
    if (next > this.limit) throw new BudgetExceeded(site, this.limit);
    this.used.set(site, next);
  }

  count(site: string): number {
    return this.used.get(site) ?? 0;
  }
}
