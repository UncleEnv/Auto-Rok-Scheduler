using System;
using System.Collections.Generic;
using System.Collections.ObjectModel;
using AutoRokScheduler.Models;

namespace AutoRokScheduler.ViewModels;

public sealed class ProfileViewModel : ObservableObject
{
    public Profile Model { get; }
    public ObservableCollection<ScheduleViewModel> Schedules { get; } = new();

    private RunState _state;
    private DateTime? _stateSince;
    private string? _busyLabel;

    public ProfileViewModel(Profile model)
    {
        Model = model;
        _state = model.LastKnownState;
        foreach (var s in model.Schedules)
            Schedules.Add(new ScheduleViewModel(s));
    }

    public string Name => Model.Name;
    public string Login => Model.Login;
    public string DeviceName => Model.DeviceName;
    /// <summary>Service name, with the site language when the account pins one ("ROKBOT (EN)").</summary>
    public string ServiceText => string.IsNullOrWhiteSpace(Model.Language)
        ? Model.Service.DisplayName()
        : $"{Model.Service.DisplayName()} ({Model.Language})";
    public string BrowserText => Model.Browser.ToString();
    public string ProfileKeyText => Model.EffectiveProfileKey;

    /// <summary>
    /// The header's second line: login, device name where the service uses one, and the
    /// browser. Built here rather than as several bound TextBlocks so an empty part leaves
    /// no stray "·" behind it.
    /// </summary>
    public string DetailLine
    {
        get
        {
            var parts = new List<string>();
            if (!string.IsNullOrWhiteSpace(Model.Login)) parts.Add(Model.Login);
            if (!string.IsNullOrWhiteSpace(Model.DeviceName)) parts.Add(Model.DeviceName);
            parts.Add(Model.Browser.ToString());
            return string.Join("  ·  ", parts);
        }
    }

    /// <summary>Sidebar subtitle. Leads with the service: it's the one place all accounts
    /// are visible at once, so which site each drives should be readable without clicking.</summary>
    public string Subtitle =>
        ServiceText + " · " + (string.IsNullOrWhiteSpace(Model.Login) ? "(no login set)" : Model.Login);

    public RunState State
    {
        get => _state;
        set
        {
            if (SetProperty(ref _state, value))
            {
                _stateSince = DateTime.Now;
                Model.LastKnownState = value;
                OnPropertyChanged(nameof(StatusText));
                OnPropertyChanged(nameof(SinceText));
            }
        }
    }

    /// <summary>Enter the transient "working" state, remembering which action so the
    /// UI can show STARTING… vs STOPPING…</summary>
    public void SetWorking(BotAction action)
    {
        _busyLabel = action == BotAction.Stop ? "STOPPING…" : "STARTING…";
        State = RunState.Working;
        OnPropertyChanged(nameof(StatusText));
    }

    /// <summary>Enter the "checking current status" transient state (used on startup).</summary>
    public void SetChecking()
    {
        _busyLabel = "CHECKING…";
        State = RunState.Working;
        OnPropertyChanged(nameof(StatusText));
    }

    public string StatusText => _state switch
    {
        RunState.Running => "STARTED",
        RunState.Stopped => "STOPPED",
        RunState.Working => _busyLabel ?? "WORKING…",
        RunState.Error => "ERROR",
        _ => "UNKNOWN"
    };

    public string SinceText => _stateSince is { } t ? $"since {t:HH:mm}" : "";

    public void RefreshHeader()
    {
        OnPropertyChanged(nameof(Name));
        OnPropertyChanged(nameof(Login));
        OnPropertyChanged(nameof(DeviceName));
        OnPropertyChanged(nameof(ServiceText));
        OnPropertyChanged(nameof(DetailLine));
        OnPropertyChanged(nameof(BrowserText));
        OnPropertyChanged(nameof(ProfileKeyText));
        OnPropertyChanged(nameof(Subtitle));
    }
}
