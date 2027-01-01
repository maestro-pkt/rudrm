# The audit shipper (audit-shipper.sh): psql from the Postgres image, plus curl, which checks
# Vector's certificate.
FROM postgres:17-alpine
RUN apk add --no-cache curl
