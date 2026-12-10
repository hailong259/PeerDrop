FROM --platform=$BUILDPLATFORM node:26.14.0-bookworm-slim@sha256:c54438ba7af5c051f986abcbd084d07111a0c442343f3c27941806a4dddcb57c AS web-build
WORKDIR /source
COPY package.json package-lock.json ./
COPY src/web/package.json src/web/package.json
RUN npm ci --no-audit --no-fund
COPY src/web src/web
RUN npm run build --workspace @peerdrop/web

FROM --platform=$BUILDPLATFORM mcr.microsoft.com/dotnet/sdk:10.0.405-noble@sha256:aff8e56307cc2389d1b07d60a2d9512402361d445be6e24630e1edf89ae50bcd AS server-build
WORKDIR /source
COPY global.json Directory.Build.props Directory.Packages.props ./
COPY src/server/PeerDrop.Server.csproj src/server/packages.lock.json src/server/
RUN dotnet restore src/server/PeerDrop.Server.csproj --locked-mode
COPY src/server src/server
COPY --from=web-build /source/src/web/dist/ src/server/wwwroot/
RUN dotnet publish src/server/PeerDrop.Server.csproj --configuration Release --no-restore -p:UseAppHost=false --output /publish \
    && mkdir -p /dp-keys && chmod 700 /dp-keys

FROM mcr.microsoft.com/dotnet/aspnet:10.0.16-noble-chiseled@sha256:2721816bf06e13da5a162a9e3ee759ae475697f75730e25cca647976034896e0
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
