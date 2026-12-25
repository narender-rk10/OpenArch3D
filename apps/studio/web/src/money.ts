/** F-210: an amount in any currency, written as people there write it ("₹12,34,000", "¥1,200,000"). */
export function formatMoney(value: number, currency: string): string {
  try {
    return new Intl.NumberFormat(currency === 'INR' ? 'en-IN' : undefined, { style: 'currency', currency, maximumFractionDigits: 0 }).format(value);
  } catch {
    // A code the browser does not know: show it plainly.
    return `${currency} ${Math.round(value).toLocaleString()}`;
  }
}
