// Test tool. Stands in for a program that opens new files for a while (a
// scanner, an indexer, a backup tool) and does not let them be deleted
// meanwhile: waits for the opener's private copy to appear in `temp`, opens
// it for reading and holds it for `holdMs`.
// Compiled, because the copy exists for about a millisecond and a loop
// written in a script is too slow to find it. Plain C# 5, so that Windows
// PowerShell 5.1 can compile it with Add-Type.
using System;
using System.IO;
using System.Threading;

public static class CopyHolder {
  public static int Run(string temp, string ready, string held, string released, int holdMs) {
    File.WriteAllText(ready, "ready");
    DateTime deadline = DateTime.UtcNow.AddSeconds(60);
    while (DateTime.UtcNow < deadline) {
      string[] directories;
      try { directories = Directory.GetDirectories(temp, "arconte-db-check-*"); } catch (Exception) { continue; }
      foreach (string directory in directories) {
        string file = Path.Combine(directory, "copy.sqlite");
        if (!File.Exists(file)) continue;
        FileStream handle;
        // Others may read and write it; nobody may delete it.
        try { handle = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite); } catch (Exception) { continue; }
        File.WriteAllText(held, file);
        Thread.Sleep(holdMs);
        // Written before letting go: whoever finds this file and the copy
        // gone knows the copy was deleted only after the wait.
        File.WriteAllText(released, "released");
        handle.Dispose();
        return 0;
      }
    }
    return 3;
  }
}
