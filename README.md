# LocalServices-Backend
AI-Powered Local Services Marketplace

## Service progress

The service progress API requires a valid bearer token signed with `JWT_SECRET`.
It serves progress for the authenticated provider or customer; clients cannot
choose another account's bookings.

- `GET /api/service-progress` lists the authenticated user's bookings and their progress.
- `PATCH /api/service-progress/:bookingId` lets the provider move a confirmed booking to `In Progress`, then to `Completed`. An optional `note` (up to 500 characters) is recorded in the milestone history.
- `POST /api/service-progress/:bookingId/confirm` lets the customer confirm a provider-completed service. Review eligibility is enabled only after this confirmation.
