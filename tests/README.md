# Automatic checks

`npm test` starts the system on a throw-away database, runs the checks below and stops it.

| File | What it checks |
|---|---|
| `01-finance.test.mjs` | Finance rights, fee structure, billing, payments, reversals, statements, a student's own statement |
| `02-fee-types.test.mjs` | Fee Setup Fee Types feed the fee structure; Inactive / Optional / Charge Once when billing |
| `03-payment-methods.test.mjs` | Record Payment uses the Payment Methods of Fee Setup |
| `04-discounts-and-pay-details.test.mjs` | Discounts of Fee Setup on a statement; How to Pay in the Student Portal |
| `05-security.test.mjs` | A role never set up can only open and read; one AdmNo per student |

## Run them on your computer (PowerShell, in the project folder)

1. Use a database whose name contains the word `test`. **It is deleted and created again on every run**, so never use the real one. A local PostgreSQL works, for example:
   ```powershell
   $env:TEST_DATABASE_URL = "postgresql://postgres:YOUR-PASSWORD@localhost:5432/fewa_test?sslmode=disable"
   npm test
   ```
2. Every line shows `PASS` or `FAIL`; the last line says whether everything passed.

## On GitHub

`.github/workflows/tests.yml` runs the same checks on every pull request, with its own temporary PostgreSQL. A green tick means they passed. Add new checks as `tests/NN-name.test.mjs` (they run in name order on the same database; the first file sets up the first accounts).