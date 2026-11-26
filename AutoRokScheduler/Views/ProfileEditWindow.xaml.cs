using System;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using AutoRokScheduler.Models;
using AutoRokScheduler.Services;

namespace AutoRokScheduler.Views;

public partial class ProfileEditWindow : Window
{
    private readonly Profile _model;
    private readonly bool _isNew;

    /// <summary>The service this account was on when the dialog opened, so a change can be flagged.</summary>
    private readonly BotServiceKind _originalService;

    /// <summary>Looks up a service's site config — the languages it offers come from there.</summary>
    private readonly Func<BotServiceKind, SiteConfig> _siteFor;

    public ProfileEditWindow(Profile model, string[] existingKeys, bool isNew,
                             Func<BotServiceKind, SiteConfig> siteFor)
    {
        InitializeComponent();
        _model = model;
        _isNew = isNew;
        _originalService = model.Service;
        _siteFor = siteFor;

        Title = isNew ? "Add account" : "Edit account";
        TitleText.Text = Title;

        NameBox.Text = model.Name;
        LoginBox.Text = model.Login;
        DeviceBox.Text = model.DeviceName;
        ProfileKeyBox.Text = model.BrowserProfileKey;
        BrowserCombo.SelectedIndex = model.Browser == BrowserKind.Chrome ? 1 : 0;
        ServiceCombo.SelectedIndex = Array.IndexOf(BotServices.All, model.Service) is var i && i >= 0 ? i : 0;
        UpdateServiceHints();   // SelectionChanged has already run, but not for an unchanged index

        if (!isNew)
        {
            // Prefill the decrypted password so it can be viewed/kept.
            var pw = CredentialProtector.Decrypt(model.EncryptedPassword);
            PassBox.Password = pw;
            PassHint.Visibility = Visibility.Visible;
        }

        if (existingKeys.Length > 0)
            KeyHint.Text = $"Leave blank for its own isolated session. Type the same value as another account to share a login/session.\nExisting: {string.Join(", ", existingKeys)}";

        // Activate() before Focus(): launching msedgedriver/Edge can briefly steal the
        // foreground, and Focus() on a non-foreground window silently does nothing --
        // which looks exactly like a dialog that opened but refuses to accept typing.
        Loaded += (_, _) => { Activate(); NameBox.Focus(); };
    }

    private void TitleBar_MouseDown(object sender, MouseButtonEventArgs e)
    {
        if (e.ChangedButton == MouseButton.Left) DragMove();
    }

    // ------------------------------------------------------------- service

    private BotServiceKind SelectedService =>
        BotServices.FromDisplayName((ServiceCombo.SelectedItem as ComboBoxItem)?.Content?.ToString());

    private void ServiceCombo_SelectionChanged(object sender, SelectionChangedEventArgs e)
        => UpdateServiceHints();

    /// <summary>
    /// Keeps the hints honest about the chosen service: the two sites are signed into
    /// differently, and switching an existing account between them means a different
    /// browser session (and so a fresh sign-in), which should not be a surprise.
    /// Also rebuilds the language picker, which only some services have.
    /// </summary>
    private void UpdateServiceHints()
    {
        if (ServiceHint is null || DeviceHint is null || LanguagePanel is null || DevicePanel is null)
            return;   // still being parsed

        var service = SelectedService;
        var site = _siteFor(service);
        FillLanguages(service);

        DevicePanel.Visibility = site.PromptsForDeviceName ? Visibility.Visible : Visibility.Collapsed;

        ServiceHint.Text = service == BotServiceKind.RokBots
            ? "Signs in at rokbots.org and presses Start/Stop there."
            : "Signs in at auto-rok.pro and switches Auto on/off for the tab(s) on that login.";

        if (!_isNew && service != _originalService)
            ServiceHint.Text += " Changing the service gives this account a separate browser session, so it will sign in again on its next run.";

        DeviceHint.Text = service == BotServiceKind.RokBots
            ? "Only used if the site asks for a device name — leave blank if it doesn't."
            : "The name the site asks for on first sign-in (e.g. Uncle).";
    }

    /// <summary>
    /// Shows the languages the chosen service offers, hiding the picker entirely for one
    /// that has no language switch. Keeps the account's own choice when it is still on
    /// offer, otherwise falls back to English — the language the automation can read.
    /// </summary>
    private void FillLanguages(BotServiceKind service)
    {
        var languages = _siteFor(service).Languages ?? Array.Empty<string>();

        LanguagePanel.Visibility = languages.Length > 0 ? Visibility.Visible : Visibility.Collapsed;
        LanguageCombo.Items.Clear();
        if (languages.Length == 0) return;

        foreach (var code in languages)
            LanguageCombo.Items.Add(code);

        var wanted = service == _originalService ? _model.Language : null;
        var index = Array.FindIndex(languages, c => string.Equals(c, wanted, StringComparison.OrdinalIgnoreCase));
        if (index < 0) index = Array.FindIndex(languages, c => string.Equals(c, "EN", StringComparison.OrdinalIgnoreCase));
        LanguageCombo.SelectedIndex = index >= 0 ? index : 0;
    }

    private void Save_Click(object sender, RoutedEventArgs e)
    {
        var name = NameBox.Text.Trim();
        if (string.IsNullOrWhiteSpace(name)) { Error("Account name is required."); return; }

        var login = LoginBox.Text.Trim();
        if (string.IsNullOrWhiteSpace(login)) { Error("Login (username) is required."); return; }

        // Password: required for a brand-new account; optional (keep existing) when editing.
        if (PassBox.Password.Length > 0)
            _model.EncryptedPassword = CredentialProtector.Encrypt(PassBox.Password);
        else if (_isNew)
        { Error("Password is required."); return; }

        _model.Name = name;
        _model.Login = login;
        _model.Service = SelectedService;
        // Blank for a service with no language switch, so a stale code can't linger after
        // an account is moved between services.
        _model.Language = LanguagePanel.Visibility == Visibility.Visible
            ? LanguageCombo.SelectedItem as string ?? ""
            : "";
        // Likewise: a device name left over from auto-rok.com would otherwise linger in the
        // account header for a service that never asks for one.
        _model.DeviceName = DevicePanel.Visibility == Visibility.Visible ? DeviceBox.Text.Trim() : "";
        _model.BrowserProfileKey = ProfileKeyBox.Text.Trim();
        _model.Browser = (BrowserCombo.SelectedItem as ComboBoxItem)?.Content?.ToString() == "Chrome"
            ? BrowserKind.Chrome : BrowserKind.Edge;

        DialogResult = true;
    }

    private void Cancel_Click(object sender, RoutedEventArgs e) => DialogResult = false;

    private void Error(string msg) => ErrorText.Text = msg;
}
