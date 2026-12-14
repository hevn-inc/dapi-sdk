import { Decimal, type MoneyAmount, type Transaction } from '@hevn/dapi-sdk';

export class Money {
  static readonly TYPING = /^\d*(\.\d{0,6})?$/;

  static text(value: MoneyAmount | null | undefined): string {
    if (value === null || value === undefined) return '0';
    try {
      return Decimal.normalize(value);
    } catch {
      return String(value);
    }
  }

  static scale(value: MoneyAmount): number {
    return (typeof value === 'string' ? value : Money.text(value)).split('.')[1]?.length ?? 0;
  }

  static fromUnits(units: bigint, scale: number): string {
    const digits = (units < 0n ? -units : units).toString().padStart(scale + 1, '0');
    const whole = digits.slice(0, digits.length - scale);
    const body = scale ? `${whole}.${digits.slice(-scale)}` : whole;
    return units < 0n ? `-${body}` : body;
  }

  static sum(values: MoneyAmount[]): string {
    const scale = Math.max(0, ...values.map((value) => Money.scale(value)));
    return Money.fromUnits(
      values.reduce((total, value) => total + Decimal.toUnits(value, scale), 0n),
      scale,
    );
  }

  static portion(value: MoneyAmount, step: number, steps: number): string {
    const scale = Money.scale(value);
    return Money.fromUnits((Decimal.toUnits(value, scale) * BigInt(step)) / BigInt(steps), scale);
  }

  static group(value: string): string {
    const negative = value.startsWith('-');
    const [whole, fraction] = value.replace('-', '').split('.');
    const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return `${negative ? '-' : ''}${grouped}${fraction === undefined ? '' : `.${fraction}`}`;
  }

  static show(value: MoneyAmount | null | undefined): string {
    let text: string;
    try {
      text = Decimal.normalize(value ?? 0);
    } catch {
      return String(value);
    }
    const [whole, fraction = ''] = text.split('.');
    return Money.group(`${whole}.${fraction.padEnd(2, '0')}`);
  }

  static typed(current: string, input: string): string | null {
    const next = current + input;
    return Money.TYPING.test(next) ? next : null;
  }
}

export interface FlowSeries {
  currency: string;
  days: number;
  incoming: number[];
  outgoing: number[];
  totalIn: string;
  totalOut: string;
}

export class Flow {
  static readonly DAY_MS = 86_400_000;
  static readonly SCALE = 6;
  static readonly MIN_ROWS = 3;

  static series(transactions: Transaction[], now: number, days = 14): FlowSeries | null {
    const settled = transactions.filter((row) => row.status === 'success' || row.status === 'pending');
    const counts = new Map<string, number>();
    for (const row of settled) {
      const currency = Flow.side(row)?.currency;
      if (currency) counts.set(currency, (counts.get(currency) ?? 0) + 1);
    }
    const currency = [...counts.entries()].sort((left, right) => right[1] - left[1])[0]?.[0];
    if (!currency) return null;

    const incoming = Array.from({ length: days }, () => 0n);
    const outgoing = Array.from({ length: days }, () => 0n);
    let used = 0;
    for (const row of settled) {
      const side = Flow.side(row);
      const age = Math.floor((now - Date.parse(row.time)) / Flow.DAY_MS);
      if (side?.currency !== currency || !(age >= 0 && age < days)) continue;
      let units: bigint;
      try {
        units = Decimal.toUnits(side.amount, Flow.SCALE);
      } catch {
        continue;
      }
      (row.isIncome ? incoming : outgoing)[days - 1 - age] += units;
      used += 1;
    }
    if (used < Flow.MIN_ROWS) return null;

    const peak = [...incoming, ...outgoing].reduce((left, right) => (right > left ? right : left), 0n);
    const level = (units: bigint) => (peak === 0n ? 0 : Number((units * 8n + peak - 1n) / peak));
    const total = (buckets: bigint[]) =>
      Money.fromUnits(
        buckets.reduce((left, right) => left + right, 0n),
        Flow.SCALE,
      );
    return { currency, days, incoming: incoming.map(level), outgoing: outgoing.map(level), totalIn: total(incoming), totalOut: total(outgoing) };
  }

  static side(row: Transaction) {
    return row.isIncome ? (row.to ?? row.from) : (row.from ?? row.to);
  }
}

export class Format {
  static short(address: string | null | undefined): string {
    if (!address) return '';
    return address.length > 14 ? `${address.slice(0, 6)}…${address.slice(-4)}` : address;
  }

  static ago(iso: string | null | undefined, now: number): string {
    const then = Date.parse(iso ?? '');
    if (!Number.isFinite(then)) return '';
    const seconds = Math.max(0, Math.floor((now - then) / 1000));
    if (seconds < 60) return 'now';
    if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
    if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h ago`;
    if (seconds < 86_400 * 30) return `${Math.floor(seconds / 86_400)}d ago`;
    return new Date(then).toISOString().slice(0, 10);
  }

  static words(value: string): string {
    const spaced = value.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ');
    return spaced.charAt(0).toUpperCase() + spaced.slice(1).toLowerCase();
  }
}
