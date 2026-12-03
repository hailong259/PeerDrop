FROM --platform=$BUILDPLATFORM node:26.13.1-bookworm-slim@sha256:0042e17d232a87a2cd485be1da7900fca4d10a4ad11b29e9285da1d2e54798c9 AS web-build
WORKDIR /source
COPY package.json package-lock.json ./
COPY src/web/package.json src/web/package.json
RUN npm ci --no-audit --no-fund
COPY src/web src/web
RUN npm run build --workspace @peerdrop/web

FROM --platform=$BUILDPLATFORM mcr.microsoft.com/dotnet/sdk:10.0.404-noble@sha256:cf3f65c82e25016f002204a1940137934f5a368b4fa7084b6b744b08a4832eff AS server-build
WORKDIR /source
COPY global.json Directory.Build.props Directory.Packages.props ./
COPY src/server/PeerDrop.Server.csproj src/server/packages.lock.json src/server/
RUN dotnet restore src/server/PeerDrop.Server.csproj --locked-mode
COPY src/server src/server
COPY --from=web-build /source/src/web/dist/ src/server/wwwroot/
RUN dotnet publish src/server/PeerDrop.Server.csproj --configuration Release --no-restore -p:UseAppHost=false --output /publish \
    && mkdir -p /dp-keys && chmod 700 /dp-keys

FROM mcr.microsoft.com/dotnet/aspnet:10.0.15-noble-chiseled@sha256:9ff147edbb811d8943cef69d05ede5b54f1420e90e3485e2a09150b7ebc0a832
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
