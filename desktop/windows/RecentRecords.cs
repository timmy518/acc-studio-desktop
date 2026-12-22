using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;

namespace AccStudio
{
    // An optional read-only excerpt from authenticated chat pages and updates.
    // No cookies, attachments, server credentials or raw HTTP responses.
    internal static class RecentRecords
    {
        const int Budget = 512 * 1024;
        sealed class Entry
        {
            public string ts { get; set; }
            public string agent { get; set; }
            public string role { get; set; }
            public string summary { get; set; }
        }
        sealed class Page { public Entry[] entries { get; set; } }
        static string Filename(string id) => Path.Combine(Runtime.Home, "recent-" + Guid.ParseExact(id, "D").ToString("N") + ".bin");
        static byte[] Entropy(string id) => Encoding.UTF8.GetBytes("ACC Studio recent " + id);
        internal static bool Exists(string id) => Guid.TryParseExact(id, "D", out _) && File.Exists(Filename(id));
        internal static void Clear(string id) { if (Exists(id)) File.Delete(Filename(id)); }
        static string Clip(string value, int n)
        {
            if ((value ?? "").Length <= n) return value ?? "";
            return value.Substring(0, char.IsHighSurrogate(value[n - 1]) ? n - 1 : n) + "…";
        }
        internal static void Save(string id, string body)
        {
            var values = Runtime.Parse<Page>(body)?.entries;
            if (values == null || values.Length == 0) return;
            var history = Exists(id) ? Read(id) : new string[0];
            var latest = values.Where(e => e != null && !string.IsNullOrWhiteSpace(e.summary))
                .Select(item => Clip(item.ts, 32) + "  ·  " + Clip(item.agent, 32) + "  ·  " + Clip(item.role, 16)
                    + "\r\n" + Clip(item.summary, 8000) + "\r\n\r\n");
            var records = new List<string>();
            int remaining = Budget - 1024;
            foreach (string line in history.Concat(latest).Distinct(StringComparer.Ordinal)
                .OrderByDescending(s => s.Split(new[] { ' ' }, 2)[0], StringComparer.Ordinal).Take(60)) {
                remaining -= Encoding.UTF8.GetByteCount(Runtime.Json(line)) + 1;
                if (remaining < 0) break;
                records.Add(line);
            }
            if (records.Count == 0) return;
            records.Reverse();
            if (history.SequenceEqual(records)) return;
            var encrypted = ProtectedData.Protect(Encoding.UTF8.GetBytes(Runtime.Json(records)), Entropy(id), DataProtectionScope.CurrentUser);
            if (encrypted.Length > Budget) return;
            string file = Filename(id), tmp = file + ".tmp";
            File.WriteAllBytes(tmp, encrypted);
            if (File.Exists(file)) File.Replace(tmp, file, null);
            else File.Move(tmp, file);
        }
        internal static string Open(string id) => string.Concat(Read(id));
        static string[] Read(string id)
        {
            string file = Filename(id);
            if (new FileInfo(file).Length > Budget) throw new InvalidDataException();
            return Runtime.Parse<string[]>(Encoding.UTF8.GetString(
                ProtectedData.Unprotect(File.ReadAllBytes(file), Entropy(id), DataProtectionScope.CurrentUser)));
        }
    }
}
