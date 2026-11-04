// JARVIS Always Ready: the background wake-phrase listener.
//
// A small Windows program that listens for "Hey Jarvis" or "Hi Jarvis" and
// says so on stdout. JARVIS (desktop/lib/wake.cjs) starts it, reads it and
// stops it; it has no window, no network and no files.
//
// Recognition is Windows' own, offline, and needs nothing installed:
//   onecore  Windows.Media.SpeechRecognition, the on-device recogniser behind
//            Windows 10/11 speech (the default). Measured on this project's
//            test clips through a real microphone it found clearly more wake
//            phrases than the older engine; see desktop/README.md.
//   sapi     System.Speech, the older desktop recogniser, used when the
//            on-device one has no English (some Windows editions), and the
//            engine the file-based accuracy test can drive.
// Either is given a list of exactly two phrases, plus decoys: what a wake
// phrase is most often confused with ("okay Jarvis", "hey Travis", the name on
// its own), so that sound has somewhere better to land. A wake is reported
// only when
//   - the wake list won, with "hey" or "hi" and then "jarvis",
//   - its confidence clears the threshold,
//   - it took no longer than a called name does (a match that took several
//     seconds was a sentence forced onto the phrase), and
//   - the last wake was more than the cooldown ago.
// "Jarvis" on its own is a decoy, so it can never wake JARVIS.
//
// Privacy: audio is analysed in memory by Windows and dropped. Nothing is
// recorded, written or sent, and nothing said that is not a wake phrase is
// ever printed: not even the recogniser's guess at it. The on-device
// recogniser does not need, and this does not use, Windows' online speech.
//
// Protocol (one JSON object per line on stdout):
//   {"event":"ready","engine":"onecore","language":"en-GB",...}
//   {"event":"mic","state":"ok|none|blocked","device":"Microphone Array (...)"}
//   {"event":"listening"} / {"event":"paused"}
//   {"event":"wake","phrase":"hey jarvis","confidence":0.53,"ms":910}
//   {"event":"near","phrase":"hi jarvis","confidence":0.04,...}  refused
//   {"event":"error","code":"...","message":"..."}
// --paused starts it paused: the microphone is not opened until "resume".
// Commands on stdin, one per line: pause, resume, quit. End of input (JARVIS
// gone, for any reason) means quit, so this never outlives its owner.
//
// Exit codes: 0 asked to stop, 3 no English recogniser, 4 bad arguments.

using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using Microsoft.Win32;
using Sapi = System.Speech.Recognition;
using WinRT = Windows.Media.SpeechRecognition;

static class JarvisWake
{
    static readonly object OutLock = new object();
    static readonly object Gate = new object();

    static readonly string[] WakePhrases = { "hey jarvis", "hi jarvis" };

    static readonly string[] DecoyPhrases =
    {
        "jarvis", "okay jarvis", "ok jarvis", "thanks jarvis", "thank you jarvis", "yes jarvis", "no jarvis", "right jarvis",
        "hey travis", "hi travis", "hey harvey", "hi harvey", "hey marcus", "hi marcus", "hey charlie", "hi charlie",
        "hey guys", "hi guys", "hi there", "hey there", "hey you", "hey jack", "hi jack", "hey jarrod", "hey davis", "hi davis",
        "hey mavis", "hi mavis", "hey chris", "hey boss", "hi boss", "jarvis street", "service", "hey", "hi", "hello",
    };

    // Tunable from the command line. The defaults are the measured ones:
    // desktop/scripts/wake-accuracy-win.mjs (sapi, from files) and
    // desktop/scripts/wake-live-win.mjs (both, through a real microphone).
    static string EngineArg = "auto";
    static double MinConfidence = -1; // per engine, below
    static double MinWordConfidence = 0.40; // sapi only: each word
    static int MaxPhraseMs = 1500;
    static int CooldownMs = 4000;
    static bool Decoys = true;
    static string LanguageArg = "";

    const double OneCoreDefault = 0.05;
    const double SapiDefault = 0.70;

    static string EngineName;
    static string Language;
    static IEngine Engine;
    static string BoundDevice;
    static bool Paused;
    static DateTime LastWake = DateTime.MinValue;
    static DateTime LastBuild = DateTime.MinValue;
    static string LastMicState = "";
    // Has this engine's capture been seen running, and how many rebuilds in a
    // row never saw it (see CaptureStalled)?
    static bool CaptureSeen;
    static int UnseenRebuilds;
    static DateTime CaptureLostAt = DateTime.MinValue;

    interface IEngine : IDisposable
    {
        bool Failed { get; }
        void Start();
    }

    static int Main(string[] args)
    {
        var tests = new List<string>();
        try
        {
            for (int i = 0; i < args.Length; i++)
            {
                switch (args[i])
                {
                    case "--engine": EngineArg = args[++i]; break;
                    case "--min-confidence": MinConfidence = double.Parse(args[++i], CultureInfo.InvariantCulture); break;
                    case "--min-word-confidence": MinWordConfidence = double.Parse(args[++i], CultureInfo.InvariantCulture); break;
                    case "--max-phrase-ms": MaxPhraseMs = int.Parse(args[++i], CultureInfo.InvariantCulture); break;
                    case "--cooldown-ms": CooldownMs = int.Parse(args[++i], CultureInfo.InvariantCulture); break;
                    case "--decoys": Decoys = args[++i] != "off"; break;
                    case "--language": LanguageArg = args[++i]; break;
                    case "--test-wav": tests.Add(args[++i]); break;
                    case "--paused": Paused = true; break;
                    default: throw new ArgumentException(args[i]);
                }
            }
            if (EngineArg != "auto" && EngineArg != "onecore" && EngineArg != "sapi") throw new ArgumentException("--engine");
        }
        catch (Exception e)
        {
            Error("bad_arguments", e.Message);
            return 4;
        }

        // Files can only be fed to the older engine.
        if (tests.Count > 0) EngineArg = "sapi";
        if (EngineArg != "sapi")
        {
            Language = OneCoreEngine.PickLanguage(LanguageArg);
            if (Language != null) EngineName = "onecore";
            else if (EngineArg == "onecore")
            {
                Error("no_recognizer", "Windows' on-device speech recognition has no English.");
                return 3;
            }
        }
        if (EngineName == null)
        {
            Language = SapiEngine.PickLanguage(LanguageArg);
            if (Language == null)
            {
                Error("no_recognizer", "Windows has no English speech recogniser installed (Settings > Time & language > Speech).");
                return 3;
            }
            EngineName = "sapi";
        }
        if (MinConfidence < 0) MinConfidence = EngineName == "onecore" ? OneCoreDefault : SapiDefault;
        Emit("{\"event\":\"ready\",\"engine\":" + Q(EngineName) + ",\"language\":" + Q(Language) +
             ",\"decoys\":" + (Decoys ? "true" : "false") + ",\"minConfidence\":" + N(MinConfidence) +
             ",\"maxPhraseMs\":" + MaxPhraseMs + "}");
        if (Paused) Emit("{\"event\":\"paused\"}");

        if (tests.Count > 0) return RunFiles(tests);

        var input = new Thread(ReadCommands) { IsBackground = true, Name = "stdin" };
        input.Start();

        // Everything about the microphone is settled here, on one thread, every
        // second and a half: is it allowed, which one is the default, is the
        // engine bound to it and still alive. Polling rather than device
        // notifications keeps the failure cases (unplugged, switched, driver
        // reset after sleep, privacy switch flipped) on one tested path.
        while (true)
        {
            lock (Gate) Reconcile();
            Thread.Sleep(1500);
        }
    }

    // -- the microphone --------------------------------------------------------

    static void Reconcile()
    {
        if (Paused)
        {
            StopEngine();
            return;
        }
        if (MicrophoneBlocked())
        {
            StopEngine();
            MicState("blocked", "");
            return;
        }
        string device, name;
        if (!DefaultCaptureDevice(out device, out name))
        {
            StopEngine();
            MicState("none", "");
            return;
        }
        bool fresh = Engine == null || Engine.Failed || device != BoundDevice;
        if (!fresh && !CaptureStalled()) return;
        // A device that fails on every bind must not spin the CPU.
        if ((DateTime.UtcNow - LastBuild).TotalMilliseconds < 3000) return;
        LastBuild = DateTime.UtcNow;
        StopEngine();
        IEngine e = EngineName == "onecore" ? (IEngine)new OneCoreEngine() : new SapiEngine(null);
        try
        {
            e.Start();
            Engine = e;
            BoundDevice = device;
            CaptureSeen = false;
            CaptureLostAt = DateTime.MinValue;
            LastMicState = "";
            MicState("ok", name);
            Emit("{\"event\":\"listening\"}");
        }
        catch (UnauthorizedAccessException)
        {
            // Windows refused the microphone: privacy settings, or policy.
            try { e.Dispose(); } catch { }
            MicState("blocked", "");
        }
        catch (Exception ex)
        {
            try { e.Dispose(); } catch { }
            Error("mic_open_failed", ex.GetType().Name + ": " + ex.Message);
        }
    }

    // Measured on this PC: when another program opens the microphone for a
    // call or for voice (JARVIS's own window does), Windows stops the audio
    // stream of a recogniser that was already listening, and never restarts
    // it. Nothing reports an error; it just never hears anything again, until
    // it is rebuilt. So the listener watches its own capture stream and
    // rebuilds when that has stopped for three seconds.
    static bool CaptureStalled()
    {
        bool? running = CaptureRunning();
        if (running == null) return false; // cannot tell: no evidence either way
        if (running == true)
        {
            CaptureSeen = true;
            UnseenRebuilds = 0;
            CaptureLostAt = DateTime.MinValue;
            return false;
        }
        if (CaptureLostAt == DateTime.MinValue)
        {
            CaptureLostAt = DateTime.UtcNow;
            return false;
        }
        // Stopped after it ran: three seconds. Never seen running (another
        // program opened the microphone within a second of this one, or this
        // Windows names its capture differently): 3, 6, 12... up to 60 seconds
        // between attempts, so it recovers without ever spinning.
        double wait = CaptureSeen ? 3000 : Math.Min(3000 * Math.Pow(2, UnseenRebuilds), 60000);
        if ((DateTime.UtcNow - CaptureLostAt).TotalMilliseconds < wait) return false;
        if (!CaptureSeen) UnseenRebuilds++;
        Error("capture_stalled", "Windows stopped this listener's audio (another program opened the microphone); listening again");
        return true;
    }

    /// <summary>
    /// Is the engine's audio stream running on the default microphone? The
    /// on-device recogniser captures in Windows' SpeechRuntime process; SAPI
    /// captures in this one. Null when that cannot be read.
    /// </summary>
    static bool? CaptureRunning()
    {
        IMMDeviceEnumerator en = null;
        IMMDevice dev = null;
        IAudioSessionManager2 mgr = null;
        IAudioSessionEnumerator sessions = null;
        IntPtr unk = IntPtr.Zero;
        try
        {
            en = (IMMDeviceEnumerator)new MMDeviceEnumerator();
            if (en.GetDefaultAudioEndpoint(1, 0, out dev) != 0 || dev == null) return null;
            var iid = typeof(IAudioSessionManager2).GUID;
            if (dev.Activate(ref iid, 23, IntPtr.Zero, out unk) != 0 || unk == IntPtr.Zero) return null;
            mgr = (IAudioSessionManager2)Marshal.GetObjectForIUnknown(unk);
            if (mgr.GetSessionEnumerator(out sessions) != 0 || sessions == null) return null;
            int count;
            if (sessions.GetCount(out count) != 0) return null;
            int me = System.Diagnostics.Process.GetCurrentProcess().Id;
            bool any = false;
            for (int i = 0; i < count; i++)
            {
                IAudioSessionControl2 c = null;
                try
                {
                    if (sessions.GetSession(i, out c) != 0 || c == null) continue;
                    int state;
                    uint pid;
                    if (c.GetState(out state) != 0 || c.GetProcessId(out pid) != 0) continue;
                    if (state != 1) continue; // AudioSessionStateActive
                    bool ours = EngineName == "onecore" ? ProcessName(pid) == "SpeechRuntime" : pid == me;
                    if (ours) any = true;
                }
                finally { if (c != null) Marshal.ReleaseComObject(c); }
            }
            return any;
        }
        catch { return null; }
        finally
        {
            if (sessions != null) Marshal.ReleaseComObject(sessions);
            if (mgr != null) Marshal.ReleaseComObject(mgr);
            if (unk != IntPtr.Zero) Marshal.Release(unk);
            if (dev != null) Marshal.ReleaseComObject(dev);
            if (en != null) Marshal.ReleaseComObject(en);
        }
    }

    static string ProcessName(uint pid)
    {
        try { using (var p = System.Diagnostics.Process.GetProcessById((int)pid)) return p.ProcessName; }
        catch { return ""; }
    }

    static void StopEngine()
    {
        var e = Engine;
        Engine = null;
        BoundDevice = null;
        // Releases the audio device: Windows' microphone indicator goes out here.
        if (e != null) try { e.Dispose(); } catch { }
    }

    static void MicState(string state, string device)
    {
        string key = state + "|" + device;
        if (key == LastMicState) return;
        LastMicState = key;
        Emit("{\"event\":\"mic\",\"state\":" + Q(state) + ",\"device\":" + Q(device) + "}");
    }

    /// Windows Settings > Privacy > Microphone: the device-wide switch, the
    /// user's, and the one for desktop apps. Any off: the microphone is not opened.
    static bool MicrophoneBlocked()
    {
        const string root = @"Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone";
        return Denied(Registry.LocalMachine, root) || Denied(Registry.CurrentUser, root) ||
               Denied(Registry.CurrentUser, root + @"\NonPackaged");
    }

    static bool Denied(RegistryKey hive, string path)
    {
        try
        {
            using (var k = hive.OpenSubKey(path))
                return k != null && string.Equals(k.GetValue("Value") as string, "Deny", StringComparison.OrdinalIgnoreCase);
        }
        catch { return false; }
    }

    // -- the decision ------------------------------------------------------------

    /// The one decision, for both engines: is this a wake?
    static void Consider(string phrase, double confidence, double weakestWord, long ms, bool recognised)
    {
        if (phrase != "hey jarvis" && phrase != "hi jarvis") return;
        bool ok = recognised && confidence >= MinConfidence && weakestWord >= MinWordConfidence && ms >= 0 && ms <= MaxPhraseMs;
        string detail = ",\"phrase\":" + Q(phrase) + ",\"confidence\":" + N(confidence) +
                        (weakestWord < 1 ? ",\"weakestWord\":" + N(weakestWord) : "") + ",\"ms\":" + ms;
        if (!ok)
        {
            Emit("{\"event\":\"near\"" + detail + ",\"recognised\":" + (recognised ? "true" : "false") + "}");
            return;
        }
        var now = DateTime.UtcNow;
        if ((now - LastWake).TotalMilliseconds < CooldownMs) return;
        LastWake = now;
        Emit("{\"event\":\"wake\"" + detail + "}");
    }

    // -- Windows' on-device recogniser (Windows.Media.SpeechRecognition) ---------------

    sealed class OneCoreEngine : IEngine
    {
        WinRT.SpeechRecognizer rec;
        volatile bool failed;
        volatile bool closing;

        public bool Failed { get { return failed; } }

        public static string PickLanguage(string wanted)
        {
            try
            {
                var tags = WinRT.SpeechRecognizer.SupportedGrammarLanguages.Select(l => l.LanguageTag).ToList();
                return PickEnglish(tags, wanted);
            }
            catch { return null; }
        }

        public void Start()
        {
            rec = new WinRT.SpeechRecognizer(new Windows.Globalization.Language(Language));
            rec.Constraints.Add(new WinRT.SpeechRecognitionListConstraint(WakePhrases, "wake"));
            if (Decoys) rec.Constraints.Add(new WinRT.SpeechRecognitionListConstraint(DecoyPhrases, "decoy"));
            var compiled = Done(rec.CompileConstraintsAsync());
            if (compiled.Status != WinRT.SpeechRecognitionResultStatus.Success)
                throw new InvalidOperationException("grammar: " + compiled.Status);
            var session = rec.ContinuousRecognitionSession;
            // Never stop for quiet: a workshop can be silent for hours.
            session.AutoStopSilenceTimeout = TimeSpan.FromDays(30);
            session.ResultGenerated += new Windows.Foundation.TypedEventHandler<WinRT.SpeechContinuousRecognitionSession,
                WinRT.SpeechContinuousRecognitionResultGeneratedEventArgs>((s, a) => OnResult(a.Result));
            session.Completed += new Windows.Foundation.TypedEventHandler<WinRT.SpeechContinuousRecognitionSession,
                WinRT.SpeechContinuousRecognitionCompletedEventArgs>((s, a) =>
                {
                    if (closing) return;
                    // Microphone gone, audio problem, or Windows ended it: rebuild.
                    Error("engine_stopped", a.Status.ToString());
                    failed = true;
                });
            Done(session.StartAsync());
        }

        static void OnResult(WinRT.SpeechRecognitionResult r)
        {
            if (r == null || r.Constraint == null || r.Constraint.Tag != "wake") return;
            bool recognised = r.Status == WinRT.SpeechRecognitionResultStatus.Success && r.Confidence != WinRT.SpeechRecognitionConfidence.Rejected;
            Consider((r.Text ?? "").ToLowerInvariant(), r.RawConfidence, 1, (long)r.PhraseDuration.TotalMilliseconds, recognised);
        }

        public void Dispose()
        {
            closing = true;
            var r = rec;
            rec = null;
            if (r == null) return;
            try { Done(r.ContinuousRecognitionSession.CancelAsync()); } catch { }
            try { r.Dispose(); } catch { }
        }
    }

    // WinRT async without the SDK's awaiters, which a stock .NET Framework 4.8
    // compiler cannot reach: wait for it to finish, then take the result.
    static T Done<T>(Windows.Foundation.IAsyncOperation<T> op)
    {
        while (op.Status == Windows.Foundation.AsyncStatus.Started) Thread.Sleep(10);
        if (op.Status == Windows.Foundation.AsyncStatus.Error) throw op.ErrorCode;
        return op.GetResults();
    }

    static void Done(Windows.Foundation.IAsyncAction op)
    {
        while (op.Status == Windows.Foundation.AsyncStatus.Started) Thread.Sleep(10);
        if (op.Status == Windows.Foundation.AsyncStatus.Error) throw op.ErrorCode;
        op.GetResults();
    }

    // -- the older desktop recogniser (System.Speech, SAPI) --------------------------

    sealed class SapiEngine : IEngine
    {
        readonly string waveFile;
        Sapi.SpeechRecognitionEngine e;
        volatile bool failed;
        public readonly ManualResetEventSlim Finished = new ManualResetEventSlim(false);

        public SapiEngine(string waveFile) { this.waveFile = waveFile; }

        public bool Failed { get { return failed; } }

        public static string PickLanguage(string wanted)
        {
            var tags = Sapi.SpeechRecognitionEngine.InstalledRecognizers().Select(r => r.Culture.Name).ToList();
            return PickEnglish(tags, wanted);
        }

        public void Start()
        {
            var info = Sapi.SpeechRecognitionEngine.InstalledRecognizers()
                .First(r => string.Equals(r.Culture.Name, Language, StringComparison.OrdinalIgnoreCase));
            e = new Sapi.SpeechRecognitionEngine(info);
            var wake = new Sapi.GrammarBuilder { Culture = info.Culture };
            wake.Append(new Sapi.Choices("hey", "hi"));
            wake.Append("jarvis");
            e.LoadGrammar(new Sapi.Grammar(wake) { Name = "wake" });
            if (Decoys)
            {
                var decoy = new Sapi.GrammarBuilder { Culture = info.Culture };
                decoy.Append(new Sapi.Choices(DecoyPhrases));
                e.LoadGrammar(new Sapi.Grammar(decoy) { Name = "decoy" });
            }
            // Everything else said in the room lands here instead of on a phrase.
            var other = new Sapi.GrammarBuilder { Culture = info.Culture };
            other.AppendWildcard();
            e.LoadGrammar(new Sapi.Grammar(other) { Name = "other" });
            e.SpeechRecognized += (s, a) => OnResult(a.Result, true);
            e.SpeechRecognitionRejected += (s, a) => OnResult(a.Result, false);
            e.RecognizeCompleted += (s, a) =>
            {
                if (a.Error != null)
                {
                    Error("engine_stopped", a.Error.GetType().Name + ": " + a.Error.Message);
                    failed = true;
                }
                Finished.Set();
            };
            if (waveFile != null) e.SetInputToWaveFile(waveFile);
            else e.SetInputToDefaultAudioDevice();
            e.RecognizeAsync(Sapi.RecognizeMode.Multiple);
        }

        static void OnResult(Sapi.RecognitionResult r, bool recognised)
        {
            if (r == null || r.Grammar == null || r.Grammar.Name != "wake" || r.Words.Count != 2) return;
            long ms = -1;
            try { if (r.Audio != null) ms = (long)r.Audio.Duration.TotalMilliseconds; } catch { }
            Consider(string.Join(" ", r.Words.Select(w => w.Text.ToLowerInvariant())), r.Confidence,
                     r.Words.Min(w => (double)w.Confidence), ms, recognised);
        }

        public void Dispose()
        {
            var x = e;
            e = null;
            if (x == null) return;
            try { x.RecognizeAsyncCancel(); } catch { }
            try { x.SetInputToNull(); } catch { }
            try { x.Dispose(); } catch { }
        }
    }

    static string PickEnglish(List<string> tags, string wanted)
    {
        var english = tags.Where(t => t.StartsWith("en", StringComparison.OrdinalIgnoreCase)).ToList();
        if (english.Count == 0) return null;
        foreach (var name in new[] { wanted, CultureInfo.CurrentUICulture.Name, "en-GB", "en-US" })
        {
            if (string.IsNullOrEmpty(name)) continue;
            var hit = english.FirstOrDefault(t => string.Equals(t, name, StringComparison.OrdinalIgnoreCase));
            if (hit != null) return hit;
        }
        return english[0];
    }

    // -- commands ------------------------------------------------------------------

    static void ReadCommands()
    {
        string line;
        try
        {
            while ((line = Console.In.ReadLine()) != null)
            {
                switch (line.Trim())
                {
                    case "pause":
                        lock (Gate) { Paused = true; StopEngine(); LastMicState = ""; }
                        Emit("{\"event\":\"paused\"}");
                        break;
                    case "resume":
                        // Rebind from scratch: after sleep the device may be a new one.
                        lock (Gate) { Paused = false; StopEngine(); LastBuild = DateTime.MinValue; Reconcile(); }
                        break;
                    case "quit":
                        Quit();
                        break;
                }
            }
        }
        catch { }
        Quit();
    }

    static void Quit()
    {
        lock (Gate) StopEngine();
        Environment.Exit(0);
    }

    // -- file tests (older engine) ---------------------------------------------------

    /// The same grammars and the same decision, fed from WAV files instead of
    /// the microphone: wake-accuracy-win.mjs uses this.
    static int RunFiles(List<string> files)
    {
        foreach (var f in files)
        {
            LastWake = DateTime.MinValue;
            Emit("{\"event\":\"file\",\"file\":" + Q(Path.GetFileName(f)) + "}");
            var e = new SapiEngine(f);
            try
            {
                e.Start();
                e.Finished.Wait(TimeSpan.FromSeconds(60));
            }
            catch (Exception ex)
            {
                Error("file_failed", ex.GetType().Name + ": " + ex.Message);
            }
            e.Dispose();
            Emit("{\"event\":\"file-done\",\"file\":" + Q(Path.GetFileName(f)) + "}");
        }
        return 0;
    }

    // -- the default capture device (Core Audio) ----------------------------------------

    static bool DefaultCaptureDevice(out string id, out string name)
    {
        id = null;
        name = "";
        IMMDeviceEnumerator en = null;
        IMMDevice dev = null;
        try
        {
            en = (IMMDeviceEnumerator)new MMDeviceEnumerator();
            // eCapture, eConsole. Fails with "not found" when there is none.
            if (en.GetDefaultAudioEndpoint(1, 0, out dev) != 0 || dev == null) return false;
            if (dev.GetId(out id) != 0 || string.IsNullOrEmpty(id)) return false;
            name = FriendlyName(dev);
            return true;
        }
        catch { return false; }
        finally
        {
            if (dev != null) Marshal.ReleaseComObject(dev);
            if (en != null) Marshal.ReleaseComObject(en);
        }
    }

    static string FriendlyName(IMMDevice dev)
    {
        IPropertyStore store = null;
        try
        {
            if (dev.OpenPropertyStore(0, out store) != 0 || store == null) return "";
            var key = new PropertyKey { fmtid = new Guid("a45c254e-df1c-4efd-8020-67d146a850e0"), pid = 14 };
            PropVariant v;
            if (store.GetValue(ref key, out v) != 0) return "";
            try { return v.vt == 31 ? Marshal.PtrToStringUni(v.p) ?? "" : ""; }
            finally { PropVariantClear(ref v); }
        }
        catch { return ""; }
        finally { if (store != null) Marshal.ReleaseComObject(store); }
    }

    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    class MMDeviceEnumerator { }

    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDeviceEnumerator
    {
        [PreserveSig] int EnumAudioEndpoints(int dataFlow, int stateMask, out IntPtr devices);
        [PreserveSig] int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice endpoint);
    }

    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDevice
    {
        [PreserveSig] int Activate(ref Guid iid, int clsCtx, IntPtr activationParams, out IntPtr iface);
        [PreserveSig] int OpenPropertyStore(int access, out IPropertyStore store);
        [PreserveSig] int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
        [PreserveSig] int GetState(out int state);
    }

    [ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioSessionManager2
    {
        [PreserveSig] int GetAudioSessionControl(IntPtr sessionGuid, int flags, out IntPtr control);
        [PreserveSig] int GetSimpleAudioVolume(IntPtr sessionGuid, int flags, out IntPtr volume);
        [PreserveSig] int GetSessionEnumerator(out IAudioSessionEnumerator sessions);
    }

    [ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioSessionEnumerator
    {
        [PreserveSig] int GetCount(out int count);
        [PreserveSig] int GetSession(int index, out IAudioSessionControl2 session);
    }

    [ComImport, Guid("bfb7ff88-7239-4fc9-8fa2-07c950be9c6d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioSessionControl2
    {
        [PreserveSig] int GetState(out int state);
        [PreserveSig] int GetDisplayName(out IntPtr name);
        [PreserveSig] int SetDisplayName(IntPtr name, IntPtr context);
        [PreserveSig] int GetIconPath(out IntPtr path);
        [PreserveSig] int SetIconPath(IntPtr path, IntPtr context);
        [PreserveSig] int GetGroupingParam(out Guid group);
        [PreserveSig] int SetGroupingParam(IntPtr group, IntPtr context);
        [PreserveSig] int RegisterAudioSessionNotification(IntPtr client);
        [PreserveSig] int UnregisterAudioSessionNotification(IntPtr client);
        [PreserveSig] int GetSessionIdentifier(out IntPtr id);
        [PreserveSig] int GetSessionInstanceIdentifier(out IntPtr id);
        [PreserveSig] int GetProcessId(out uint pid);
    }

    [ComImport, Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IPropertyStore
    {
        [PreserveSig] int GetCount(out int count);
        [PreserveSig] int GetAt(int index, out PropertyKey key);
        [PreserveSig] int GetValue(ref PropertyKey key, out PropVariant value);
    }

    [StructLayout(LayoutKind.Sequential)]
    struct PropertyKey { public Guid fmtid; public int pid; }

    [StructLayout(LayoutKind.Sequential)]
    struct PropVariant { public ushort vt; public ushort r1, r2, r3; public IntPtr p; public IntPtr p2; }

    [DllImport("ole32.dll")]
    static extern int PropVariantClear(ref PropVariant pvar);

    // -- output --------------------------------------------------------------------------

    static void Error(string code, string message)
    {
        Emit("{\"event\":\"error\",\"code\":" + Q(code) + ",\"message\":" + Q(message) + "}");
    }

    static void Emit(string json)
    {
        lock (OutLock)
        {
            try
            {
                Console.Out.Write(json + "\n");
                Console.Out.Flush();
            }
            catch
            {
                // Nobody reading: JARVIS has gone.
                Environment.Exit(0);
            }
        }
    }

    static string N(double d) { return Math.Round(d, 3).ToString(CultureInfo.InvariantCulture); }

    static string Q(string s)
    {
        var b = new StringBuilder("\"");
        foreach (char c in s ?? "")
        {
            if (c == '"' || c == '\\') b.Append('\\').Append(c);
            else if (c < 0x20) b.Append("\\u").Append(((int)c).ToString("x4"));
            else b.Append(c);
        }
        return b.Append('"').ToString();
    }
}
