######################################################################################
#                                     __                        __                   #
#      ____   ____   ____           _/  |_____________    ____ |  | __ ___________   #
#     / ___\ / ___\_/ __ \   ______ \   __\_  __ \__  \ _/ ___\|  |/ // __ \_  __ \  #
#    / /_/  > /_/  >  ___/  /_____/  |  |  |  | \// __ \\  \___|    <\  ___/|  | \/  #
#    \___  /\___  / \___  >          |__|  |__|  (____  /\___  >__|_ \\___  >__|     #
#   /_____//_____/      \/                            \/     \/     \/    \/         #
#                                                                                    #
#                     This file is part of the gge-tracker project.                  #
#        Copyrights (c) 2025 - gge-tracker.com & gge-tracker contributors            #
#                                                                                    #
######################################################################################

FROM node:26-slim AS build

WORKDIR /app
COPY ./package*.json ./
RUN npm ci --ignore-scripts
COPY . .
ARG BUILD_ENV=prod
RUN if [ "$BUILD_ENV" = "beta" ]; then \
    cp src/app/app.component.html.beta src/app/app.component.html; \
    fi
RUN if [ "$BUILD_ENV" = "beta" ]; then \
    NEW_VERSION="beta.$(date +%s)"; \
    sed -i "3s/\"version\": \".*\"/\"version\": \"${NEW_VERSION}\"/" package.json; \
    cp src/environments/environment.production-beta.ts src/environments/environment.production.ts; \
    fi
RUN if [ "$BUILD_ENV" = "local" ]; then \
    cp src/environments/environment.production-local.ts src/environments/environment.production.ts; \
    fi
RUN npm run build
RUN node scripts/inject-resource-hints.mjs \
    && npx ngsw-config dist/gge-tracker-frontend/browser ngsw-config.json \
    && node scripts/precompress.mjs

FROM debian:trixie-slim AS production

RUN apt-get update && apt-get upgrade -y \
    && apt-get install -y --no-install-recommends nginx libnginx-mod-http-brotli-static \
    && rm -rf /var/lib/apt/lists/*
COPY --from=build /app/dist /usr/share/nginx/html

RUN useradd -r -d /var/www -s /sbin/nologin nginx \
    && sed -i '/^user /d; s|^pid .*|pid /tmp/nginx.pid;|' /etc/nginx/nginx.conf \
    && chown -R nginx:nginx /usr/share/nginx/html /etc/nginx/sites-available /var/lib/nginx /var/log/nginx
COPY --chown=nginx:nginx ./nginx/nginx.conf /etc/nginx/sites-available/default
COPY --chmod=755 ./nginx/docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh

USER nginx

EXPOSE 80

CMD ["/usr/local/bin/docker-entrypoint.sh"]
