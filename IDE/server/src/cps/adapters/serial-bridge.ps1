# Eagle serial bridge: opens one RS-232 / RS-485 port with .NET System.IO.Ports (or, for a serial device server in raw
# TCP mode, "TCP:host:port") and relays bytes as hex lines,
# so the CPS worker (Node.js, which has no serial port support of its own) can talk to serial devices offline.
#   stdin  "W <hex>"  write these bytes        "Q"  close the port and exit
#   stdout "OPEN"     the port is open         "R <hex>"  bytes received        "ERR <message>"  a failure
# Works with Windows PowerShell 2.0 (Windows 7) and later; started by adapters/serial.js.
param([string]$Port, [int]$Baud = 9600, [string]$Parity = 'None', [int]$DataBits = 8, [string]$StopBits = 'One')
$ErrorActionPreference = 'Stop'
$source = @"
using System;
using System.IO;
using System.IO.Ports;
using System.Net.Sockets;
using System.Threading;

public static class EagleSerialBridge {
    static SerialPort port;
    static TcpClient tcp;
    static Stream io;
    static readonly object gate = new object();

    static void Out(string s) { lock (gate) { Console.Out.WriteLine(s); Console.Out.Flush(); } }

    static byte[] Hex(string s) {
        s = s.Trim();
        byte[] b = new byte[s.Length / 2];
        for (int i = 0; i < b.Length; i++) b[i] = Convert.ToByte(s.Substring(i * 2, 2), 16);
        return b;
    }

    static void ReadLoop() {
        byte[] buf = new byte[1024];
        while (true) {
            try {
                int n = io.Read(buf, 0, buf.Length);
                if (n <= 0) { Out("ERR connection closed"); Environment.Exit(3); }
                Out("R " + BitConverter.ToString(buf, 0, n).Replace("-", ""));
            } catch (TimeoutException) {
            } catch (Exception e) {
                Out("ERR " + e.Message);
                Environment.Exit(3);
            }
        }
    }

    public static int Run(string name, int baud, string parity, int dataBits, string stopBits) {
        try {
            if (name.StartsWith("TCP:", StringComparison.OrdinalIgnoreCase)) {
                string[] hp = name.Substring(4).Split(':');
                tcp = new TcpClient();
                tcp.Connect(hp[0], int.Parse(hp[1]));
                tcp.NoDelay = true;
                io = tcp.GetStream();
            } else {
                port = new SerialPort(name, baud, (Parity)Enum.Parse(typeof(Parity), parity, true), dataBits, (StopBits)Enum.Parse(typeof(StopBits), stopBits, true));
                port.WriteTimeout = 2000;
                port.Open();
                io = port.BaseStream;
            }
        } catch (Exception e) {
            Out("ERR " + e.Message);
            return 2;
        }
        Out("OPEN");
        Thread t = new Thread(ReadLoop);
        t.IsBackground = true;
        t.Start();
        string line;
        while ((line = Console.In.ReadLine()) != null) {
            if (line == "Q") break;
            if (line.StartsWith("W ")) {
                try { byte[] b = Hex(line.Substring(2)); io.Write(b, 0, b.Length); io.Flush(); }
                catch (Exception e) { Out("ERR " + e.Message); }
            }
        }
        try { if (port != null) port.Close(); if (tcp != null) tcp.Close(); } catch (Exception) { }
        return 0;
    }
}
"@
Add-Type -TypeDefinition $source -Language CSharp
exit [EagleSerialBridge]::Run($Port, $Baud, $Parity, $DataBits, $StopBits)
