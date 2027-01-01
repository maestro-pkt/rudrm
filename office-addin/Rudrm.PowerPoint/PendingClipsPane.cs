// plan.md §6 hand-off: "the grant also shows up in the add-in's 'Pending
// DRM clips' pane". Lists the signed-in person's unredeemed PowerPoint grants (via
// rudrm-agent) and inserts the chosen one on the current slide. Built in code, no
// designer file.
//
// This is WinForms: controls are placed with Dock (which side they stick to), and only the
// thread that made them may touch them. BeginInvoke queues work for that thread.
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Linq;
using System.Windows.Forms;
using Rudrm.Office;

namespace Rudrm.PowerPointAddIn
{
    /// <summary>
    /// The "RUDRM clips" task pane: the signed-in person's authorized clips
    /// (viewer grants plus clips already in this presentation) above, the
    /// protected regions in this presentation below.
    /// </summary>
    /// <remarks>
    /// Inserting a viewer grant redeems it (single-use, 10-minute window);
    /// inserting an in-file clip adds another copy of the same license - no new
    /// grant. Built in code, no designer file.
    /// Called by: ThisAddIn.ShowPendingPane().
    /// </remarks>
    internal sealed class PendingClipsPane : UserControl
    {
        // The clip manager, then the controls from the constructor: both lists, the status line, the
        // red notice (Notice in ClipManager), the blocking-problem alert and the buttons.
        private readonly ClipManager _clips;
        private readonly ListBox _list = new ListBox { Dock = DockStyle.Fill, IntegralHeight = false };
        private readonly ListBox _inDoc = new ListBox { Dock = DockStyle.Fill, IntegralHeight = false };
        private readonly Label _status = new Label { Dock = DockStyle.Bottom, Height = 48, ForeColor = Color.DimGray };
        private readonly Label _notice = new Label { Dock = DockStyle.Bottom, Height = 64, ForeColor = Color.DarkRed, Visible = false };
        // A problem that stops anything being inserted (this PC not approved yet, rudrm-agent not
        // answering): white on red, right under "Signed in as", so it can't be missed at the bottom.
        private readonly Label _alert = new Label { Dock = DockStyle.Top, AutoSize = false, Height = 168, Visible = false, ForeColor = Color.White, BackColor = Color.FromArgb(160, 30, 30), Padding = new Padding(8), TextAlign = ContentAlignment.TopLeft };
        private readonly Button _refresh = new Button { Text = "Refresh", Dock = DockStyle.Top };
        // Whose clips these are: the person rudrm-agent acts for (their RUDRM
        // certificate from the Windows store). Read-only here - it's chosen in
        // the agent's tray menu or with `rudrm-agent user set`.
        private readonly TextBox _user = new TextBox { Dock = DockStyle.Top, ReadOnly = true, TabStop = false, Text = "..." };
        private readonly Button _insert = new Button { Text = "Insert on current slide", Dock = DockStyle.Top };

        /// <summary>Builds the pane around the shared clip manager.</summary>
        /// <param name="clips">The add-in's clip manager (agent access + presentation state).</param>
        /// <remarks>Called by: ThisAddIn.ShowPendingPane().</remarks>
        public PendingClipsPane(ClipManager clips)
        {
            _clips = clips;
            var split = new SplitContainer { Dock = DockStyle.Fill, Orientation = Orientation.Horizontal };
            split.Panel1.Controls.Add(_list);
            split.Panel1.Controls.Add(new Label { Text = "Authorized clips", Dock = DockStyle.Top, Height = 18 });
            split.Panel2.Controls.Add(_inDoc);
            split.Panel2.Controls.Add(new Label { Text = "Protected content in this presentation (click to go to it)", Dock = DockStyle.Top, Height = 18 });
            Controls.Add(split);
            Controls.Add(_insert);
            Controls.Add(_refresh);
            Controls.Add(_alert); // added before userRow, so it docks right below "Signed in as"
            var userRow = new Panel { Dock = DockStyle.Top, Height = 24 };
            userRow.Controls.Add(_user);
            userRow.Controls.Add(new Label { Text = "Signed in as", Dock = DockStyle.Left, Width = 74, TextAlign = ContentAlignment.MiddleLeft });
            _user.Dock = DockStyle.Fill;
            Controls.Add(userRow);
            Controls.Add(_status);
            Controls.Add(_notice);

            // "+=" adds a handler to an event; "(s, e) =>" is a small function given the sender and
            // the event's details. StateChanged can come while the pane is gone, hence IsDisposed.
            _refresh.Click += (s, e) => { RefreshPending(); _clips.OpenHidden(); };
            _insert.Click += (s, e) => InsertSelected();
            _list.DoubleClick += (s, e) => InsertSelected();
            _inDoc.SelectedIndexChanged += (s, e) => RevealSelected();
            _clips.StateChanged += () => { if (!IsDisposed) BeginInvoke(new Action(RefreshInDoc)); };
        }

        /// <summary>Fills the lists as soon as the pane exists.</summary>
        /// <param name="e">Not used.</param>
        /// <remarks>Called by: Windows Forms, when the pane's window is made.</remarks>
        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            RefreshPending();
        }

        /// <summary>
        /// Ask rudrm-agent (off the UI thread) for the signed-in person's
        /// PowerPoint grants and who that person is, then rebuild both lists.
        /// </summary>
        /// <remarks>Called by: the Refresh button, OnHandleCreated(), InsertSelected(), and
        /// ThisAddIn.ShowPendingPane().</remarks>
        public void RefreshPending()
        {
            _status.Text = "Asking rudrm-agent...";
            // rudrm-agent acts for the person whose RUDRM certificate it took from
            // the Windows store; say whose clips these are. A device problem (this PC
            // not approved yet) or a failed pending call goes in the red alert under
            // "Signed in as" with the buttons greyed out, not the grey status line.
            _clips.Agent.RunAsync(a =>
            {
                object user, userError, deviceError;
                var hello = a.Hello();
                hello.TryGetValue("user", out user);
                hello.TryGetValue("userError", out userError);
                hello.TryGetValue("deviceError", out deviceError);
                var u = user as string;
                var problem = deviceError as string;
                BeginInvoke(new Action(() => _user.Text = u ?? "nobody - " + ((userError as string) ?? "rudrm-agent has no certificate chosen")));
                List<PendingGrant> grants = null;
                string pendingError = null;
                try { grants = a.Pending("ppt"); }
                catch (Exception e) { pendingError = e.Message; }
                return Tuple.Create(u, problem, grants, pendingError);
            }).ContinueWith(t => BeginInvoke(new Action(() =>
            {
                _list.Items.Clear();
                if (t.IsFaulted)
                {
                    if (_user.Text == "...") _user.Text = "unknown - rudrm-agent isn't answering";
                    ShowAlert(t.Exception.Flatten().InnerExceptions.First().Message);
                    return;
                }
                var problem = t.Result.Item2 ?? t.Result.Item4;
                if (problem != null)
                {
                    ShowAlert(problem);
                    return;
                }
                ClearAlert();
                var grants = t.Result.Item3;
                // Authorized clips: grants from the viewer (inserting redeems one),
                // then the clips already in this file (inserting adds another copy,
                // no new grant).
                foreach (var g in grants) _list.Items.Add(g);
                foreach (var c in InFile()) if (c.LicenseId != null) _list.Items.Add(new InDocClip(c.LicenseId, "In this file: " + c.Text));
                _status.Text = (_list.Items.Count == 0
                    ? "No authorized clips. Use \"Copy to PowerPoint\" in the viewer first."
                    : grants.Count == 0 ? "Clips in this file can be inserted again."
                    : grants.Count + " new clip(s) from the viewer: insert within 10 minutes of making them.");
                RefreshInDoc();
            })));
        }

        /// <summary>Shows a blocking problem (e.g. this PC isn't approved yet) in the red alert under
        /// "Signed in as" and greys out Refresh and Insert until a refresh succeeds.</summary>
        /// <param name="message">Why nothing can be inserted.</param>
        /// <remarks>Called by: RefreshPending(), on this (the UI) thread.</remarks>
        private void ShowAlert(string message)
        {
            _alert.Text = message;
            _alert.Visible = true;
            _refresh.Enabled = false;
            _insert.Enabled = false;
            _status.Text = "";
        }

        /// <summary>Hides the alert and puts Refresh and Insert back.</summary>
        /// <remarks>Called by: RefreshPending(), on this (the UI) thread.</remarks>
        private void ClearAlert()
        {
            _alert.Visible = false;
            _alert.Text = "";
            _refresh.Enabled = true;
            _insert.Enabled = true;
        }

        /// <summary>The clips already in the open presentation.</summary>
        /// <returns>The clips; empty when no presentation is open.</returns>
        /// <remarks>Called by: RefreshPending().</remarks>
        private System.Collections.Generic.List<InDocClip> InFile()
        {
            try { return _clips.Describe(Globals.ThisAddIn.Application.ActivePresentation).ToList(); }
            catch (System.Runtime.InteropServices.COMException) { return new System.Collections.Generic.List<InDocClip>(); }
        }

        /// <summary>Rebuilds the lower list and shows or hides the notice.</summary>
        /// <remarks>Called by: ClipManager.StateChanged, and RefreshPending().</remarks>
        private void RefreshInDoc()
        {
            _inDoc.Items.Clear();
            _notice.Text = _clips.Notice ?? "";
            _notice.Visible = _clips.Notice != null;
            try
            {
                foreach (var line in _clips.Describe(Globals.ThisAddIn.Application.ActivePresentation)) _inDoc.Items.Add(line);
            }
            catch (System.Runtime.InteropServices.COMException) { }
        }

        /// <summary>Goes to the region chosen in the lower list.</summary>
        /// <remarks>Called by: Windows Forms, when the lower list's selection changes.</remarks>
        private void RevealSelected()
        {
            var item = _inDoc.SelectedItem as InDocClip;
            if (item == null || item.LicenseId == null) return;
            try { _clips.Reveal(Globals.ThisAddIn.Application.ActivePresentation, item.LicenseId); }
            catch (Exception e) { _status.Text = e.Message; }
        }

        /// <summary>
        /// Inserts what is chosen in the upper list: another copy of a clip in this file, or a new
        /// clip from the viewer, which spends its grant.
        /// </summary>
        /// <remarks>Called by: the insert button, and a double click in the upper list.</remarks>
        private void InsertSelected()
        {
            if (_alert.Visible) return; // e.g. this PC isn't approved yet - the alert says why
            var inFile = _list.SelectedItem as InDocClip;
            if (inFile != null)
            {
                try
                {
                    _clips.InsertCopy(inFile.LicenseId);
                    _status.Text = "Inserted another copy.";
                    RefreshPending();
                }
                catch (Exception e) // e.g. cursor inside a protected region, no slide open
                {
                    _status.Text = e.Message;
                }
                return;
            }
            var grant = _list.SelectedItem as PendingGrant;
            if (grant == null) return;
            try
            {
                _status.Text = "Redeeming...";
                _clips.InsertAsync(grant).ContinueWith(t => BeginInvoke(new Action(RefreshPending)));
            }
            catch (Exception e) // e.g. no document open, cursor inside a protected region
            {
                _status.Text = e.Message;
            }
        }
    }
}
