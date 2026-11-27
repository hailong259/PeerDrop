FROM --platform=$BUILDPLATFORM node:26.13.1-bookworm-slim AS web-build
WORKDIR /source
COPY package.json package-lock.json ./
COPY src/web/package.json src/web/package.json
RUN npm ci --no-audit --no-fund
COPY src/web src/web
RUN npm run build --workspace @peerdrop/web

FROM --platform=$BUILDPLATFORM node:26.13.1-bookworm-slim AS sdk-download
ARG BUILDARCH
RUN set -eu; \
    case "$BUILDARCH" in \
      amd64) rid=x64; sha512=01bf048cf0495a7ce76be07b9623d385c9d9f172237d0267ded25c31f4b19604d74f1d328d0ee5fe6bcfb23cb20c41fb072c9b84fce6582c20edb1e3d93ea012 ;; \
      arm64) rid=arm64; sha512=3d2fc61a3913e3ba65f1c6188f0a193c58eb219c31fdd19a0d07ab2f4ec663fc3c5338ed3382941bac45f666c6c9b58d9082a7464223244e3ca4b18295d164a0 ;; \
      *) echo "Unsupported .NET SDK architecture: $BUILDARCH" >&2; exit 1 ;; \
    esac; \
    node --input-type=module -e ' \
      import { createWriteStream } from "node:fs"; \
      import { Readable } from "node:stream"; \
      import { pipeline } from "node:stream/promises"; \
      const response = await fetch(process.argv[1], { signal: AbortSignal.timeout(300000) }); \
      if (!response.ok) throw new Error("SDK download failed: " + response.status); \
      await pipeline(Readable.fromWeb(response.body), createWriteStream("/tmp/dotnet.tar.gz")); \
    ' "https://builds.dotnet.microsoft.com/dotnet/Sdk/10.0.115/dotnet-sdk-10.0.115-linux-$rid.tar.gz"; \
    echo "$sha512  /tmp/dotnet.tar.gz" | sha512sum -c -; \
    mkdir /opt/dotnet; tar -xzf /tmp/dotnet.tar.gz -C /opt/dotnet; rm /tmp/dotnet.tar.gz

FROM --platform=$BUILDPLATFORM mcr.microsoft.com/dotnet/aspnet:10.0.15 AS server-build
COPY --from=sdk-download /opt/dotnet /opt/dotnet
ENV DOTNET_ROOT=/opt/dotnet PATH="/opt/dotnet:$PATH"
WORKDIR /source
COPY global.json Directory.Build.props Directory.Packages.props ./
COPY src/server/PeerDrop.Server.csproj src/server/packages.lock.json src/server/
RUN dotnet restore src/server/PeerDrop.Server.csproj --locked-mode
COPY src/server src/server
COPY --from=web-build /source/src/web/dist/ src/server/wwwroot/
RUN dotnet publish src/server/PeerDrop.Server.csproj --configuration Release --no-restore --output /publish

FROM mcr.microsoft.com/dotnet/aspnet:10.0.15
WORKDIR /app
ENV ASPNETCORE_ENVIRONMENT=Production URLS=http://+:8080 PeerDrop__PublicOrigin=http://localhost:8080 PeerDrop__DataProtectionKeysDir=/home/app/.aspnet/DataProtection-Keys
EXPOSE 8080
COPY --from=server-build /publish/ ./
RUN mkdir -p /home/app/.aspnet/DataProtection-Keys && chown -R $APP_UID:$APP_UID /home/app/.aspnet
USER $APP_UID
ENTRYPOINT ["dotnet", "PeerDrop.Server.dll"]
