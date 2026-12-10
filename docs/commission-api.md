# Commission Management API (Dev-11)

All routes need `Authorization: Bearer <jwt>`. Base path: `/api`.

## Commission rules (Administrator only)
| Method | Path | Purpose |
|---|---|---|
| POST | /commission-rules | Create rule (default status Draft) |
| GET | /commission-rules?status=&category_id=&page=&limit= | List rules |
| GET | /commission-rules/:id | View rule |
| PATCH | /commission-rules/:id | Update rule (money fields locked once the rule has commissions) |
| PATCH | /commission-rules/:id/status | `{ "rule_status": "Active" \| "Inactive" }` activate / deactivate |

Example body:
```json
{ "rule_name": "Standard 10%", "commission_type": "Percentage", "rate_or_fixed_amount": 10,
  "effective_start": "2026-12-01", "category_id": null, "rule_status": "Active" }
```

## Commissions
| Method | Path | Who | Purpose |
|---|---|---|---|
| POST | /commissions/calculate | Admin | `{ "payment_id": "..." }` create commission for a payment |
| GET | /commissions | Admin | List, filters: status, provider_id, booking_id, payment_id, from, to |
| GET | /commissions/summary | Admin | Totals per status (same filters) |
| GET | /commissions/me | Provider | Own commission records |
| GET | /commissions/:id | Admin / owning provider | Record with rule, payment, booking |
| PATCH | /commissions/:id/status | Admin | `{ "status": "Confirmed", "reason": "..." }` |
| POST | /commissions/:id/adjust | Admin | `{ "adjustment_amount": -50, "reason": "..." }` (signed change from original) |

## Rules the code enforces
- Commission only for a **Successful** payment on a **Completed** booking (set `COMMISSION_REQUIRE_COMPLETED_BOOKING=false` to relax).
- One commission per payment (unique `payment_id`).
- Rule choice: category rule beats global rule; no rule = error, never a default commission.
- Overlapping active rules for the same scope are rejected.
- Amount = gross * rate / 100 (Percentage) or fixed amount (Fixed), rounded to 2 decimals, never above gross.
- `commission_amount` is never overwritten; adjustments go in `adjustment_amount`.
  Effective commission = `commission_amount + adjustment_amount`.
- Status flow: Pending > Calculated > Confirmed > Applied; Adjusted / Reversed from Confirmed/Applied; Cancelled before Confirmed.
- Every rule change, calculation, status change and adjustment writes an AuditLog entry.

## For other developers
- Dev10 (Payment) / Dev12 (Completion): `require("../services/commission.service").calculateForPayment(paymentId)`
- Dev15 (Earnings): use `getEffectiveCommissionAmount(commission)` and only deduct when status is Confirmed/Applied/Adjusted.
