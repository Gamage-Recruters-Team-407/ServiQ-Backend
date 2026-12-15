export function formatCurrency(amount, currency = "LKR") {
  const safeCurrency = currency || "LKR";
  if (amount === null || amount === undefined || amount === "" || typeof amount === "boolean") {
    return `${safeCurrency} 0.00`;
  }
  const num = Number(amount);
  if (!Number.isFinite(num)) return `${safeCurrency} 0.00`;
  return `${safeCurrency} ${num.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })}`;
}

export function formatDate(dateStr) {
  if (!dateStr) return "—";
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return String(dateStr);
  return d.toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric"
  });
}