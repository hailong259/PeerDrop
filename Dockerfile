FROM --platform=$BUILDPLATFORM node:26.15.1-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214 AS web-build
WORKDIR /source
COPY package.json package-lock.json ./
COPY src/web/package.json src/web/package.json
RUN npm ci --no-audit --no-fund
COPY src/web src/web
RUN npm run build --workspace @peerdrop/web

FROM --platform=$BUILDPLATFORM mcr.microsoft.com/dotnet/sdk:10.0.405-noble@sha256:20ea3ff66cb468380b277c332b64cf816a385e44179a11f43fbd9385de4b0f60 AS server-build
WORKDIR /source
COPY global.json Directory.Build.props Directory.Packages.props ./
COPY src/server/PeerDrop.Server.csproj src/server/packages.lock.json src/server/
RUN dotnet restore src/server/PeerDrop.Server.csproj --locked-mode
COPY src/server src/server
COPY --from=web-build /source/src/web/dist/ src/server/wwwroot/
RUN dotnet publish src/server/PeerDrop.Server.csproj --configuration Release --no-restore -p:UseAppHost=false --output /publish \
    && mkdir -p /dp-keys && chmod 700 /dp-keys

FROM mcr.microsoft.com/dotnet/aspnet:10.0.16-noble-chiseled@sha256:b0d2fb5222beaf8dd6501192a8cafbef42a04fcfcc72602ecd4c4e756aacc2fb
WORKDIR /app
ENV ASPNETCORE_ENVIRONMENT=Production \
    URLS=http://+:8080 \
    PeerDrop__PublicOrigin=http://localhost:8080 \
    PeerDrop__DataProtectionKeysDir=/home/app/.aspnet/DataProtection-Keys
EXPOSE 8080
COPY --from=server-build /publish/ ./
COPY --from=server-build --chown=$APP_UID:$APP_UID /dp-keys /home/app/.aspnet/DataProtection-Keys
USER $APP_UID
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 CMD ["dotnet", "PeerDrop.Server.dll", "--healthcheck"]
ENTRYPOINT ["dotnet", "PeerDrop.Server.dll"]
