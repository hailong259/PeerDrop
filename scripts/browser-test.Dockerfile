ARG PLAYWRIGHT_VERSION=1.65.1
FROM mcr.microsoft.com/playwright:v${PLAYWRIGHT_VERSION}-noble AS sdk
COPY dotnet-sdk.tar.gz /tmp/dotnet-sdk.tar.gz
RUN echo '01bf048cf0495a7ce76be07b9623d385c9d9f172237d0267ded25c31f4b19604d74f1d328d0ee5fe6bcfb23cb20c41fb072c9b84fce6582c20edb1e3d93ea012  /tmp/dotnet-sdk.tar.gz' | sha512sum -c - \
    && mkdir /opt/peerdrop-dotnet && tar -xzf /tmp/dotnet-sdk.tar.gz -C /opt/peerdrop-dotnet
FROM mcr.microsoft.com/playwright:v${PLAYWRIGHT_VERSION}-noble
RUN apt-get update && apt-get install -y --no-install-recommends libnss3-tools openssl ca-certificates dbus avahi-daemon libnss-mdns \
    && rm -rf /var/lib/apt/lists/*
COPY --from=sdk /opt/peerdrop-dotnet /opt/peerdrop-dotnet
ENV DOTNET_ROOT=/opt/peerdrop-dotnet PATH=/opt/peerdrop-dotnet:$PATH \
    DOTNET_CLI_TELEMETRY_OPTOUT=1 DOTNET_GENERATE_ASPNET_CERTIFICATE=false \
    DOTNET_NOLOGO=1 PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
WORKDIR /workspace
