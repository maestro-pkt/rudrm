// plan.md §6 hand-off: "the grant also shows up in the add-in's 'Pending
// DRM clips' pane". Lists the device owner's unredeemed PowerPoint grants (via
// drm-agent) and inserts the chosen one on the current slide. Built in code, no
// designer file.
using System;
using System.Drawing;
using System.Linq;
using System.Windows.Forms;
using PqDrm.Office;

namespace PqDrm.PowerPointAddIn
{
    internal sealed class PendingClipsPane : UserControl
    {
        private readonly ClipManager _clips;
        private readonly ListBox _list = new ListBox { Dock = DockStyle.Fill, IntegralHeight = false };
        private readonly ListBox _inDoc = new ListBox { Dock = DockStyle.Fill, IntegralHeight = false };
        private readonly Label _status = new Label { Dock = DockStyle.Bottom, Height = 48, ForeColor = Color.DimGray };
        private readonly Button _refresh = new Button { Text = "Refresh", Dock = DockStyle.Top };
        private readonly Button _insert = new Button { Text = "Insert on current slide", Dock = DockStyle.Top };

        public PendingClipsPane(ClipManager clips)
        {
            _clips = clips;
            var split = new SplitContainer { Dock = DockStyle.Fill, Orientation = Orientation.Horizontal };
            split.Panel1.Controls.Add(_list);
            split.Panel1.Controls.Add(new Label { Text = "Pending clips (from the viewer)", Dock = DockStyle.Top, Height = 18 });
            split.Panel2.Controls.Add(_inDoc);
            split.Panel2.Controls.Add(new Label { Text = "Protected regions in this presentation", Dock = DockStyle.Top, Height = 18 });
            Controls.Add(split);
            Controls.Add(_insert);
            Controls.Add(_refresh);
            Controls.Add(_status);

            _refresh.Click += (s, e) => RefreshPending();
            _insert.Click += (s, e) => InsertSelected();
            _list.DoubleClick += (s, e) => InsertSelected();
            _clips.StateChanged += () => { if (!IsDisposed) BeginInvoke(new Action(RefreshInDoc)); };
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            RefreshPending();
        }

        public void RefreshPending()
        {
            _status.Text = "Asking drm-agent...";
            _clips.Agent.RunAsync(a => a.Pending("ppt")).ContinueWith(t => BeginInvoke(new Action(() =>
            {
                _list.Items.Clear();
                if (t.IsFaulted)
                {
                    _status.Text = t.Exception.Flatten().InnerExceptions.First().Message;
                    return;
                }
                foreach (var g in t.Result) _list.Items.Add(g);
                _status.Text = t.Result.Count == 0
                    ? "No pending clips. Use \"Copy to PowerPoint\" in the viewer first."
                    : t.Result.Count + " pending clip(s). Grants expire 10 minutes after they're made.";
                RefreshInDoc();
            })));
        }

        private void RefreshInDoc()
        {
            _inDoc.Items.Clear();
            try
            {
                foreach (var line in _clips.Describe(Globals.ThisAddIn.Application.ActivePresentation)) _inDoc.Items.Add(line);
            }
            catch (System.Runtime.InteropServices.COMException) { }
        }

        private void InsertSelected()
        {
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
