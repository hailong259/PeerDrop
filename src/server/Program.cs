using PeerDrop.Server.Extensions;

var builder = WebApplication.CreateBuilder(args);
if (builder.Environment.IsProduction())
{
    builder.Logging.AddJsonConsole();
}

builder.Services.AddPeerDropServices(builder.Configuration);

var app = builder.Build();
app.UsePeerDropPipeline();
app.MapPeerDropEndpoints();
app.Run();

public partial class Program;
