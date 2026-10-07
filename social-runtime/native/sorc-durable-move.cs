using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Threading;

internal static class SorcDurableMove
{
    private const uint MOVEFILE_REPLACE_EXISTING = 0x00000001;
    private const uint MOVEFILE_WRITE_THROUGH = 0x00000008;

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool MoveFileEx(
        string lpExistingFileName,
        string lpNewFileName,
        uint dwFlags
    );

    public static int Main(string[] args)
    {
        if (args == null || args.Length != 2)
        {
            Console.Error.WriteLine("usage: sorc-durable-move <source> <destination>");
            return 64;
        }

        var flags = MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH;
        const int ERROR_ACCESS_DENIED = 5;
        const int ERROR_SHARING_VIOLATION = 32;
        const int attempts = 4;

        for (var attempt = 1; attempt <= attempts; attempt++)
        {
            if (MoveFileEx(args[0], args[1], flags))
            {
                return 0;
            }

            var code = Marshal.GetLastWin32Error();
            var retryable = code == ERROR_ACCESS_DENIED || code == ERROR_SHARING_VIOLATION;
            if (!retryable || attempt == attempts)
            {
                Console.Error.WriteLine("MoveFileExW failed (" + code + "): " + new Win32Exception(code).Message);
                return 1;
            }

            Thread.Sleep(50 * attempt);
        }

        return 1;
    }
}
