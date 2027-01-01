// "Send to RUDRM": the open document becomes a held item with no recipients. The person sets the
// rules and people on its console page and releases it there.
//
// The add-in converts (Rudrm.Office.Core/WordToHtml.cs) and rudrm-agent sends: .NET 4.8 can't make
// the post-quantum connection, and the agent, not this add-in, decides who can see what is sent. The
// document is not saved, closed or changed, and neither its text nor its title is logged.
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows.Forms;
using Rudrm.Office;
using Word = Microsoft.Office.Interop.Word;

namespace Rudrm.WordAddIn
{
    internal sealed class SendDocument
    {
        private readonly AgentClient _agent;
        private readonly Control _ui;
        private readonly Func<string, bool> _confirm;
        private readonly Action<string> _tell, _open;

        /// <param name="ui">A control of Word's UI thread, to come back to it.</param>
        /// <param name="confirm">Asks a yes/no question.</param>
        /// <param name="tell">Shows a message.</param>
        /// <param name="open">Opens an https address in the browser.</param>
        /// <remarks>Called by: ThisAddIn.SendToRudrm() and TestAutomation.</remarks>
        public SendDocument(AgentClient agent, Control ui, Func<string, bool> confirm, Action<string> tell, Action<string> open)
        {
            _agent = agent;
            _ui = ui;
            _confirm = confirm;
            _tell = tell;
            _open = open;
        }

        /// <summary>Converts, asks, sends. Call on the UI thread; the task ends when it is all said.</summary>
        public Task Run(Word.Document doc)
        {
            var done = new TaskCompletionSource<bool>();
            Converted converted;
            string title;
            try
            {
                if (doc == null) return Say("Open a document first.");
                converted = WordToHtml.Convert(doc.Content.WordOpenXML);
                title = Path.GetFileNameWithoutExtension(doc.Name);
                if (title.Length > 200) title = title.Substring(0, 200);
            }
            catch (WordToHtmlException e) { return Say(e.Message); }
            catch (COMException) { return Say("Word couldn't hand over this document."); }

            var question = "Send \"" + title + "\" to RUDRM?\n\n" +
                "It is held: nobody but you can open it until you set who it is for and release it in RUDRM.\n\n" +
                (converted.Dropped.Count == 0 ? "" : "Left out or changed:\n  " + string.Join("\n  ", converted.Dropped) + "\n\n") +
                "This Word file stays unprotected.";
            if (!_confirm(question))
            {
                done.SetResult(false);
                return done.Task;
            }

            Status(doc, "Sending to RUDRM...");
            // A new reference for each press: a changed document sent again makes a new item.
            var reference = "word:" + Guid.NewGuid();
            _agent.RunAsync(a => a.Submit(title, converted.Html, converted.Page, reference)).ContinueWith(t => _ui.BeginInvoke(new Action(() =>
            {
                try
                {
                    Status(doc, "");
                    if (t.IsFaulted) _tell("Not sent: " + t.Exception.GetBaseException().Message);
                    else Open(t.Result.Url);
                    done.SetResult(!t.IsFaulted);
                }
                catch (Exception e) { done.SetException(e); }
            })));
            return done.Task;
        }

        private Task Say(string message)
        {
            _tell(message);
            return Task.FromResult(false);
        }

        /// <summary>The browser opens only an https address; anything else is shown as text.</summary>
        private void Open(string url)
        {
            Uri address;
            if (Uri.TryCreate(url, UriKind.Absolute, out address) && address.Scheme == Uri.UriSchemeHttps) _open(address.AbsoluteUri);
            else _tell("Sent. Open RUDRM to release it.");
        }

        private static void Status(Word.Document doc, string text)
        {
            try { doc.Application.StatusBar = text; }
            catch (COMException) { } // Word is busy with a dialog; the status line is a courtesy
        }
    }
}
