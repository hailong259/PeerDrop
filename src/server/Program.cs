using PeerDrop.Server.Extensions;

var builder = WebApplication.CreateBuilder(args);
builder.Services.AddPeerDropServices(builder.Configuration);

var app = builder.Build();
var stunUrls = app.Configuration.ValidateAndReadStunUrls();

app.UsePeerDropPipeline();
app.MapPeerDropEndpoints(stunUrls);
app.Run();

public partial class Program;
