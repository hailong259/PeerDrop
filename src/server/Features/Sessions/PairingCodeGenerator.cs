using System.Security.Cryptography;
namespace PeerDrop.Server.Features.Sessions;
public class PairingCodeGenerator
{
    public const string Alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
    public virtual string Generate() => new(Enumerable.Range(0, 5).Select(_ => Alphabet[RandomNumberGenerator.GetInt32(Alphabet.Length)]).ToArray());
}
