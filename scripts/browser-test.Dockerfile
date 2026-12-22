ARG PLAYWRIGHT_VERSION=1.65.1
ARG DOTNET_SDK_IMAGE
FROM ${DOTNET_SDK_IMAGE} AS sdk
FROM mcr.microsoft.com/playwright:v${PLAYWRIGHT_VERSION}-noble
RUN apt-get update && apt-get install -y --no-install-recommends libnss3-tools openssl ca-certificates dbus avahi-daemon libnss-mdns \
    && rm -rf /var/lib/apt/lists/*
COPY --from=sdk /usr/share/dotnet /opt/peerdrop-dotnet
ENV DOTNET_ROOT=/opt/peerdrop-dotnet PATH=/opt/peerdrop-dotnet:$PATH \
    DOTNET_CLI_TELEMETRY_OPTOUT=1 DOTNET_GENERATE_ASPNET_CERTIFICATE=false \
    DOTNET_NOLOGO=1 PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
WORKDIR /workspace
