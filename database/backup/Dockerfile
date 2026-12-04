FROM debian:trixie-slim

# pg_dump must be at least the server's major version, and Debian 13 only ships the 17 client.
ARG POSTGRES_MAJOR=18

RUN apt-get update && apt-get upgrade -y \
  && apt-get install -y --no-install-recommends ca-certificates curl pv zstd \
  && . /etc/os-release \
  && curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc -o /usr/share/keyrings/pgdg.asc \
  && echo "deb [signed-by=/usr/share/keyrings/pgdg.asc] https://apt.postgresql.org/pub/repos/apt ${VERSION_CODENAME}-pgdg main" > /etc/apt/sources.list.d/pgdg.list \
  && apt-get update \
  && apt-get install -y --no-install-recommends postgresql-client-${POSTGRES_MAJOR} \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY backup.sh scheduler.sh ./
RUN chmod +x backup.sh scheduler.sh

ENTRYPOINT ["/app/scheduler.sh"]
