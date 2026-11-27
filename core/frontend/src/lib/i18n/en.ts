/**
 * The single source of every user-facing string, and the shape every other language
 * follows. JSX must not contain literal copy: a client component takes `useT()` from
 * `@/lib/i18n/provider`, and a server one `getT()` from `@/lib/i18n/server`.
 *
 * A language is a sibling file typed as `Dictionary`, listed in `locales.ts` and
 * `dictionaries.ts`, so the compiler refuses one with a missing key.
 */
export const en = {
  meta: {
    /** The locale dates and numbers are written in. */
    intl: "en-GB",
    /** This language, in itself, as the switcher shows it. */
    languageName: "English",
    description:
      "Governance for residential buildings: no rule without a vote, no vote that disappears.",
  },

  language: {
    label: "Language",
    switch: "Change language",
    automatic: "Automatic",
    automaticHint: "Follows your browser's language.",
    settingsHint: "Applies on this device.",
  },

  common: {
    appName: "Agora",
    loading: "Loading…",
    retry: "Try again",
    cancel: "Cancel",
    close: "Close",
    confirm: "Confirm",
    save: "Save changes",
    saving: "Saving…",
    submit: "Submit",
    submitting: "Submitting…",
    back: "Back",
    search: "Search",
    notBuiltYet: "Not built yet",
    somethingWentWrong: "Something went wrong",
    nothingHere: "Nothing here yet",
    notAvailable: "—",
    download: "Download",
    viewAll: "View all",
    optional: "Optional",
    adminOnly: "Admin only",
  },

  nav: {
    dashboard: "Dashboard",
    motions: "Motions",
    bylaws: "Bylaws",
    proposals: "Proposals",
    units: "Units",
    chat: "Ask Agora",
    settings: "Settings",
    organizationSettings: "Organization settings",
    search: "Search",
    signOut: "Sign out",
    management: "Building management",
    openMenu: "Open account menu",
    joinBuilding: "Join another building",
    backToApp: "Back to Agora",
    theme: "Theme",
    themeLight: "Light",
    themeDark: "Dark",
    themeSystem: "System",
    openNotifications: "Open notifications",
    searchPlaceholder: "Search bylaws, motions and residents",
    clearSearch: "Clear search",
    skipToContent: "Skip to content",
  },

  organization: {
    label: "Building",
    switch: "Switch building",
    yourBuildings: "Your buildings",
    onlyOne: "You belong to one building.",
    switching: "Switching…",
    roleAdmin: "Administrator",
    roleOwner: "Owner · {unit}",
    roleTenant: "Tenant · {unit}",
    // Appended to the line above when the account holds more than one unit in
    // the same building. The switcher line has to stay one line wide, so the
    // rest are counted rather than listed.
    roleMoreUnits: " +{count}",
    roleNoUnit: "No unit assigned",
    // A building whose name was never recorded. Rare, but the column allows it
    // and a blank line in the switcher reads as a rendering fault.
    unnamedBuilding: "Unnamed building",
    adminSuffix: " · admin",
    unitLabel: "Your unit here",
    unitLine: "{unit} — {role}",
    switchUnit: "Switch unit",
    yourUnits: "Units you hold here",
    allBuildings: "All buildings",
    allBuildingsCount: "{count} buildings",
    allBuildingsHint: "Everything you have here, side by side.",
    field: "Building",
    fieldHint: "Which building this belongs to.",
    choose: "Choose a building…",
    errorRequired: "Choose which building this belongs to.",
    errorNothingToChange: "Change a name or an address.",
    pickBuildingTitle: "Choose a building",
    pickBuildingBody:
      "This page covers one building at a time. Pick the one you want to work in.",
  },

  panel: {
    resident: "Resident",
    admin: "Administration",
    residentDescription: "Vote, propose ideas and read the bylaws.",
    adminDescription: "Run votes, keep the register and the bylaws.",
    switchToAdmin: "Switch to administration",
    switchToResident: "Switch to resident view",
    switching: "Switching…",
    wrongPanelTitle: "This page belongs to the other view",
    wrongPanelBodyAdmin:
      "Running votes, the register and the bylaws live in the administration view.",
    wrongPanelBodyResident:
      "Voting and proposals live in the resident view, where you act as a member of the building.",
    /** Shown where an action exists but belongs to the other panel. */
    votingIsResidentOnly:
      "Ballots are cast from the resident view. Administration runs the vote; it does not take part in it.",
    proposalsAreResidentOnly:
      "Proposals and reactions come from residents. Switch to the resident view to take part.",
  },

  marketing: {
    title: "Every rule your building lives by, decided by a vote you can verify.",
    subtitle:
      "Agora gives residents a permanent record of every decision their building has made, and a structured way to influence the next one.",
    signIn: "Sign in",
    createAccount: "Create an account",
    promise: {
      one: { title: "No rule without a vote", body: "Every decision your building makes goes through a motion its members can read." },
      two: { title: "No vote disappears", body: "Ballots are append-only and every sealed result stays auditable." },
      three: { title: "Everyone sees the same record", body: "Residents and administrators read from one shared history." },
    },
  },

  legal: {
    privacyTitle: "Privacy Policy",
    termsTitle: "Terms of Service",
    footerLabel: "Legal",
    /** Above a translated legal text. English is the original, so it shows none. */
    translationNotice: "",
    prototypeNotice:
      "Agora is a student prototype from 42 Berlin. Use test data only, and do not rely on it for real decisions.",
  },

  ballots: {
    title: "Cast your ballot",
    unitLegend: "Which unit are you voting for?",
    unitOption: "Unit {unit}",
    chooseUnitFirst: "Choose a unit to vote or to withdraw.",
    noUnit: "You hold no unit in this building, so there is no ballot to cast here.",
    ownersOnly: "Only owners vote on this motion, so there is no ballot for you here.",
    /* There is no way to read a ballot back, so this says so before anyone reloads. */
    deadlinePassed: "Voting has closed. A ballot can no longer be cast, changed or withdrawn.",
    passTitle: "Still voting?",
    passWarning: "This ballot closes for you in {seconds} s. You then go back to the Dashboard, still signed in.",
    passContinue: "Continue voting",
    passFailed: "This ballot could not be opened, so it cannot send a vote yet.",
    stateNotShown:
      "Each unit has one ballot, and casting again replaces it until voting closes. Your vote is remembered in this tab only, and forgotten when you close it or sign out.",
    rememberedCast:
      "Unit {unit}: you voted {choice} on {time}, in this tab. You can change it until voting closes.",
    withdraw: "Withdraw this unit's ballot",
    resend: "Send again",
    castConfirmed: "The ballot for unit {unit} is recorded: {choice}.",
    withdrawConfirmed: "The ballot for unit {unit} is withdrawn.",
    confirmationCode: "Confirmation code",
    failure: {
      invalid: "That ballot could not be sent. Reload the page and try again.",
      signIn: "Your session has expired. Sign in again.",
      forbidden: "This request did not come from an Agora page, so it was refused.",
      noAccess:
        "This account cannot vote for that unit on this motion. In a tenant vote, a unit with a tenant is voted for by the tenant; its owner votes only for a unit without one.",
      notOpen: "Voting is not open for this motion.",
      passExpired: "Your time on this ballot ran out, and nothing was sent. Open the motion again to vote.",
      locked: "Another ballot for this unit is being processed, and yours was not sent. You can send it again.",
      notBuilt: "Voting is not available for this motion yet.",
      unavailable: "Voting is temporarily unavailable. Try again later.",
      /* Never "rejected" or "not counted": either could be false. */
      unknown:
        "Your ballot may have been recorded, but we could not confirm it. To be sure, you can cast it again.",
      unknownWithdraw:
        "Your withdrawal may have gone through, but we could not confirm it. To be sure, you can withdraw again.",
    },
  },

  results: {
    failure: {
      invalid: "This request is not valid. Reload the page and try again.",
      signIn: "Your session has expired. Sign in again.",
      accessRefused: "This account cannot see the result of this motion.",
      resultPending: "The result is not sealed yet. Try again later.",
      noResult: "This motion was cancelled, so it has no result.",
      noReceipt: "This unit has no ballot in the sealed result, so it has no receipt.",
      notBuilt: "Results are not available for this motion yet.",
      resultUnavailable: "The result is temporarily unavailable. Try again later.",
      receiptUnavailable: "The receipt is temporarily unavailable. Try again later.",
    },
    outcome: {
      passed: "Passed",
      failed: "Rejected",
      no_quorum: "No quorum",
    },
    rows: {
      tallyYes: "Yes (weight)",
      tallyNo: "No (weight)",
      passingThreshold: "Passing threshold",
      quorumThreshold: "Quorum threshold (units)",
      eligibleWeight: "Eligible weight",
      eligibleUnitCount: "Eligible units",
      ballotUnitCount: "Live ballots",
    },
    receipt: {
      title: "Your receipts",
      download: "Download receipt",
      verify: "Verify vote",
    },
  },

  receiptCheck: {
    title: "Check a vote receipt",
    intro: "Your receipt file shows how your unit voted. This page checks that your ballot is in the final count and that the result is on the public blockchain. The file stays on this device.",
    pasteLabel: "Paste the receipt",
    uploadLabel: "Or choose the receipt file",
    check: "Check",
    checking: "Checking…",
    counted: "Counted",
    countedBody: "Your ballot is in the final count, and the result is on the public blockchain.",
    notCounted: "Not counted",
    notCountedBody: "This receipt does not match the sealed result. The failed step is below.",
    unableToVerify: "Unable to verify",
    unknownDeployment: "This page does not know the blockchain contract that the receipt names.",
    unsupportedVersion: "This receipt has a newer format than this page can read.",
    unreachable: "The page could not reach the blockchain. Try again later.",
    notAReceipt: "The file is not a receipt download.",
    steps: {
      file: "This file is a receipt download",
      ballot: "Your ballot is in the final count",
      result: "The vote service signed this result",
      chain: "The signed result is on the public blockchain",
    },
    state: {
      pass: "Passed",
      fail: "Failed",
      not_run: "Not checked",
    },
    summaryLabel: "Your receipt",
    outcome: "Result",
    choice: "Your unit voted",
    weight: "Your unit's weight",
    tallyYes: "Yes",
    tallyNo: "No",
    checkedIds: "This page checked the receipt of motion {motion} and unit {unit}. Compare them with the motion and the unit on your building's page.",
    indexLimit: "The signature does not cover the position of your ballot in the list (leaf_index and leaf_count).",
    txLink: "See the transaction on the blockchain explorer",
    howItWorks: {
      title: "How does this work?",
      one: "The receipt holds your ballot and a path of fingerprints (hashes) up to the root of the sealed count. The page rebuilds the root.",
      two: "The vote service signs a digest of the result. The page rebuilds the digest and recovers the signer.",
      three: "The page asks the public blockchain for the digest that the vote service stored, and for the signer address that the contract trusts.",
    }
  },

  auth: {
    loginTitle: "Sign in to Agora",
    loginSubtitle: "Use your building account to continue.",
    accountDeleted: "Your account has been deleted.",
    email: "Email",
    emailPlaceholder: "you@example.com",
    password: "Password",
    passwordPlaceholder: "••••••••",
    signIn: "Sign in",
    signingIn: "Signing in…",
    noAccount: "Don't have an account?",
    registerLink: "Create one",
    haveAccount: "Already have an account?",
    loginLink: "Sign in",
    registerTitle: "Create your account",
    registerSubtitle:
      "Your administrator assigns your unit after the account exists.",
    newPassword: "Password",
    newPasswordHint: "At least 8 characters.",
    passwordConfirmation: "Repeat password",
    acceptLegalBefore: "I accept the ",
    acceptLegalTerms: "Terms of Service",
    acceptLegalBetween: " and the ",
    acceptLegalPrivacy: "Privacy Policy",
    acceptLegalAfter: ".",
    createAccount: "Create account",
    creatingAccount: "Creating account…",
    /* The action threw instead of answering: nginx's rate limit (429), no
       connection, or an unexpected error the action rethrew. The message has
       to fit all three, since the form can't tell them apart. */
    requestFailed:
      "The request didn't go through: too many attempts, or a problem on our side. Wait a minute and try again.",
    registerDoneTitle: "Account created",
    registerDoneBody:
      "You are not in a building yet. Sign in to paste an invitation code, or to ask for a building of your own.",
    registerDoneAction: "Go to sign in",
    /* The signed-in-but-building-less state. Not an error — a waiting room. */
    welcomeTitle: "You're signed in",
    welcomeSignedInAs: "Signed in as",
    welcomeWaitingTitle: "Waiting for a building",
    welcomeWaitingBody:
      "Agora is organised by building, and your account is not part of one yet. An administrator has to add you to a unit before there is anything to see.",
    welcomeInvitedTitle: "Were you invited?",
    welcomeInvitedBody:
      "Paste the invitation code an administrator gave you. Opening their link while signed in fills this in for you.",
    claimLabel: "Invitation code",
    claimPlaceholder: "43 characters",
    claimAction: "Join the building",
    claimWorking: "Joining…",
    welcomeOwnOrgTitle: "Do you manage a building?",
    welcomeOwnOrgBody:
      "You can ask for a building of your own. Once it is approved you become its administrator and can add units and residents yourself.",
    requestOrgName: "Building name",
    requestOrgNameRequired: "Enter the building's name.",
    requestOrgNameTooLong: "That name is too long.",
    requestOrgAddress: "Address (optional)",
    requestOrgAddressTooLong: "That address is too long.",
    requestOrgAction: "Request a building",
    requestOrgWorking: "Sending…",
    requestOrgStatusesTitle: "Your buildings",
    requestOrgSubmitted: "Sent on {date}",
    requestOrgAwaitingBadge: "Not active yet",
    requestOrgAwaitingBody:
      "A superuser reviews this request. Once it is approved, you become the building's administrator.",
    requestOrgRejectedBadge: "Rejected",
    requestOrgRejectedBody: "This request was not approved. You can send a new one.",
    requestOrgRejectedReason: "Reason: {reason}",
    requestOrgDeletionBadge: "Will be deleted",
    requestOrgDeletionBody:
      "This building is locked and will be deleted on {date}.",
    requestOrgWithdraw: "Withdraw request",
    requestOrgWithdrawing: "Withdrawing…",
    welcomeSignOut: "Sign out",

    demoAccountsTitle: "Demo accounts",
    demoAccountsHint: "Click a row to fill the form.",
    demoRoleAdmin: "Administrator · owner of 2A",
    demoRoleOwner: "Owner of 3B",
    demoRoleTenant: "Tenant in 1A",
    demoRoleMultiUnit: "Owner of 1B, tenant in 3A",
    demoRoleNewcomer: "No building yet",
  },

  dashboard: {
    title: "Dashboard",
    subtitleResident: "What is open to you right now.",
    greeting: "Welcome back",
    identityOwner: "Owner of unit {unit}",
    identityTenant: "Tenant in unit {unit}",
    identityNoUnit: "No unit assigned yet",
    identityAdmin: "Administrator",
    myUnitLine: "Unit {unit} — {role}",
    myUnitMore: "You hold {count} more here — switch in the sidebar.",
    estateTitle: "Your buildings",
    estateUnits: "Units",
    estateOccupied: "Occupied",
    estateVacant: "Vacant",
    estateResidents: "Residents",
    estateOwners: "Owners",
    estateTenants: "Tenants",
    estatePeopleNote:
      "Counted by person, not by unit. Somebody who owns one unit and rents another is counted in both.",
    estateInvites: "{count} invitation(s) waiting to be accepted.",
    activeMotions: "Motions you can vote on",
    activeMotionsEmpty: "No motions are open for your unit right now.",
    recentNotifications: "Recent activity",
    recentNotificationsEmpty: "No activity yet.",
    topProposals: "Most supported proposals",
    topProposalsEmpty: "No open proposals yet.",
    quickLinks: "Quick links",
    openBuilding: "Open this building",
  },

  motions: {
    notFound: "Motion not found.",
    invalidRequest: "That motion could not be saved: part of it is not valid.",
    outcomeUnknown:
      "We could not confirm whether this went through. It may have been saved, so check the motion before trying again.",
    title: "Motions",
    subtitle: "Every formal decision put to the building.",
    tabDrafts: "Drafts",
    tabActive: "Active",
    tabPast: "Past",
    emptyDrafts: "No drafts.",
    emptyActive: "No active motions.",
    emptyPast: "No past motions yet.",
    create: "New motion",
    quorum: "Quorum",
    quorumValue: "{value}% of eligible weight",
    passingValue: "{value}% of votes to pass",
    chooseBuilding: "Motions are listed per building. Choose which one to open.",
    loadMore: "Load more",
    opens: "Opens",
    closes: "Closes",
    closed: "Closed",
    youVoted: "You voted {choice}",
    notVoted: "You have not voted",
    // Several units in one building means several ballots, so the card counts
    // them instead of naming a single choice that would not be the whole truth.
    youVotedUnits: "You voted with {voted} of {total} units",
    notVotedUnits: "None of your {count} units has voted",
    notEligible: "Your unit is not eligible for this vote",
    typeTenant: "Tenant vote",
    typeOwner: "Owner vote",
    statusDraft: "Draft",
    statusInProgress: "Being prepared",
    statusPublished: "Published",
    statusOpen: "Open",
    statusSealInProgress: "Sealing",
    statusClosedYes: "Passed",
    statusClosedNo: "Rejected",
    statusCancelledNoQuorum: "No quorum",
    statusCancelledByAdmin: "Cancelled",
    statusSealFailed: "Seal failed",
    detail: {
      votingNotAvailable: "Voting and results are not available for this motion yet.",
      publishedNotice:
        "This motion is published and in its reading period. Voting starts only once it is confirmed open.",
      whatItMeans: "What your vote means",
      meansYes: "Voting YES",
      meansNo: "Voting NO",
      meansAbstain: "Abstaining",
      proposedChange: "Proposed change to clause {clause}",
      proposedRepeal: "Proposed removal of clause {clause}",
      proposedNewClause: "Proposed new clause {clause}",
      currentWording: "Current wording",
      proposedWording: "Proposed wording",
      repealWording: "Wording that would stop applying",
      newClauseWording: "Wording that would be added",
      attachment: "Attachment",
      cancelled: "This motion was cancelled",
      voteYes: "Yes",
      voteNo: "No",
      voteAbstain: "Abstain",
      votingClosed: "Voting is closed.",
      results: "Result",
      quorumMet: "Quorum met",
      quorumNotMet: "Quorum not met",
      yesWeight: "Yes",
      noWeight: "No",
      abstainWeight: "Abstain",
      participation: "Participation",
      participationValue: "{participated}% of the eligible vote took part",
      sealedAt: "Sealed",
      anchoredTx: "Anchor",
      adminActions: "Administrator actions",
      cancelMotion: "Cancel motion",
      cancelTitle: "Cancel this motion",
      cancelDescription:
        "Cancelling is permanent. Residents see the reason you give here. If a correction is needed, publish a new motion afterward.",
      cancelReason: "Cancellation reason",
      cancelReasonPlaceholder: "Explain why this motion is being withdrawn…",
      cancelConfirm: "Cancel motion",
      retrySeal: "Retry seal",
      sealNow: "Seal the result",
      sealHint:
        "Voting has closed. Sealing computes the result from the ballot record and publishes it to the building.",
      votingIsResidentOnly:
        "Ballots are cast from the resident view. Administration runs the vote; it does not take part in it.",
      sealFailedNotice:
        "Sealing this motion failed. The tally below is recomputed from the ballot record and can be re-sealed.",
    },
    form: {
      title: "Create a motion",
      subtitle: "Save a draft first. You can edit it until it is published.",
      edit: "Edit draft",
      editTitle: "Edit draft",
      backToMotion: "Back to the motion",
      noLongerDraft: "This motion is no longer a draft, so it cannot be edited.",
      fieldPassingRule:
        "Passes when the Yes share of the votes cast reaches this value.",
      passingBelowHalf:
        "Below 50%, a motion can pass with more No than Yes.",
      passingTie:
        "At 50%, a tie passes.",
      passingMajority:
        "A tie fails: Yes needs more than half.",
      passingUnanimous:
        "Unanimity: a single No fails it.",
      createOutcomeUnknown:
        "We could not confirm whether this draft was saved. Check the Drafts tab before saving it again.",
      fieldTitle: "Title",
      fieldTitlePlaceholder: "Install a secure bike storage rack in the courtyard",
      fieldDescription: "Description",
      fieldDescriptionPlaceholder:
        "What is being decided, what it costs, and what happens if it passes…",
      fieldType: "Motion type",
      fieldTypeTenant: "Tenant vote",
      fieldTypeOwner: "Owner vote",
      fieldQuorum: "Quorum threshold (%)",
      fieldPassing: "Passing threshold (%)",
      errorTitleRequired: "Give the motion a title.",
      errorTitleTooLong: "That title is too long.",
      errorDescriptionRequired: "Explain what is being decided.",
      errorInvalidText: "This text holds a character that cannot be saved.",
      errorPercent: "Enter a percentage from 0 to 100, with at most two decimals.",
      errorPassingZero: "The passing threshold must be above 0.",
      errorDateRequired: "Choose a date and time.",
      errorWindowTooShort: "Voting must stay open for at least 30 minutes.",
      fieldOpensAt: "Voting opens",
      fieldClosesAt: "Voting closes",
      saveDraft: "Save as draft",
      publish: "Publish",
      publishTitle: "Publish this motion?",
      publishDescription:
        "Publishing is irreversible and notifies every eligible unit. No field can be edited afterward.",
      publishConfirm: "Publish motion",
      fieldOpensAtHint:
        "The motion is published before voting opens, so this time must still be ahead when you press Publish.",
      startPassed:
        "Voting was set to open at {time}, and that time has passed. A motion can only be published before its voting opens. Edit the draft, move the opening time later, then publish.",
      publishRefused:
        "The motion was not published. Its voting must open after the moment you publish it and stay open for at least 30 minutes. Check both times in the draft and try again.",
      publishConflict:
        "The motion was not published, because its state does not allow it. The page now shows the motion as it is. If it is still a draft, check it and try again.",
      errorProposedTextRequired: "Provide the proposed wording for the selected clause.",
    },
  },

  bylaws: {
    title: "Bylaws",
    subtitle: "The living rulebook of the building. Every clause links to the vote behind it.",
    showRepealed: "Show repealed clauses",
    empty: "No clauses have been recorded yet.",
    lastAmended: "Last amended {date}",
    neverAmended: "Original text, never amended",
    statusActive: "Active",
    statusRepealed: "Repealed",
    statusSuperseded: "Superseded",
    /** Administration proposes; the building decides. Hence "propose". */
    proposeAmendment: "Propose new wording",
    proposeRepeal: "Propose removal",
    proposeNewClause: "Propose a new clause",
    pending: {
      badge: "Change proposed",
      amendTitle: "A change to this clause is on the ballot",
      repealTitle: "Removal of this clause is on the ballot",
      body: "It applies only if the motion passes. Until then, the wording below is the rule.",
      takesEffect: "Would take effect {date}, if the motion passes",
      openMotion: "Open the motion",
      wouldBecome: "Would become",
      wouldBeRemoved: "Would stop applying",
    },
    detail: {
      history: "Amendment history",
      original: "Original text",
      version: "Version {n}",
      current: "Current version",
      producedBy: "Produced by motion",
      sealedOn: "Sealed {date}",
      noHistory: "This clause has never been amended.",
      repealedBy: "Repealed by motion",
    },
  },

  validation: {
    emailInvalid: "Enter a valid email address.",
    emailTooLong: "Email addresses are at most 255 characters.",
    passwordRequired: "Enter your password.",
    passwordTooShort: "Passwords are at least 8 characters.",
    passwordTooLong: "Passwords are at most 128 characters.",
    newPasswordRequired: "Choose a password.",
    newPasswordTooShort: "Use at least 8 characters.",
    newPasswordTooLong: "Use at most 128 characters.",
    passwordRepeat: "Repeat your password.",
    passwordsDiffer: "The two passwords do not match.",
    acceptLegal: "Accept the Terms of Service and the Privacy Policy to continue.",
    inviteCodeInvalid: "That does not look like an invitation code.",
  },

  proposals: {
    errorTitleTooShort: "Give the proposal a descriptive title.",
    errorBodyTooShort: "Explain the problem and what you would like done.",
    errorArchiveReasonTooShort: "An archive reason of at least 10 characters is required.",
    title: "Proposals",
    subtitle: "Ideas from residents, ranked by support. Proposals are not votes.",
    tabOpen: "Open",
    tabArchived: "Archived",
    emptyOpen: "No open proposals. Be the first to submit one.",
    emptyArchived: "No archived proposals.",
    submittedBy: "Unit {unit}",
    submit: "New proposal",
    submitTitle: "Submit a proposal",
    submitDescription:
      "Proposals are visible to every resident. An administrator may turn a well-supported proposal into a formal motion.",
    fieldTitle: "Title",
    fieldTitlePlaceholder: "Add EV charging points in the garage",
    fieldBody: "Details",
    fieldBodyPlaceholder: "Explain the problem and what you would like to see done…",
    submitConfirm: "Submit proposal",
    submitted: "Proposal submitted.",
    thumbsUp: "Support",
    thumbsDown: "Oppose",
    archivedOn: "Archived {date}",
    archiveReason: "Reason for archiving",
    archive: "Archive proposal",
    archiveTitle: "Archive this proposal",
    archiveDescription:
      "Every resident is notified and sees the reason you give here. The proposal stays visible in the Archived tab.",
    archiveReasonPlaceholder: "Explain why this proposal is being archived…",
    archiveConfirm: "Archive proposal",
    reactionLocked: "Archived proposals cannot be reacted to.",
  },

  units: {
    errorNumberRequired: "Give the unit a number.",
    errorNumberTooLong: "Unit numbers are at most 255 characters.",
    errorNameTooLong: "Unit names are at most 255 characters.",
    title: "Units",
    subtitle: "The building's units, who holds them and how each has participated.",
    deleteUnit: "Delete unit",
    deleteUnitTitle: "Delete this unit?",
    deleteUnitDescription:
      "Unit {unit} is removed from the building. This cannot be undone.",
    deleteUnitOccupied:
      "A unit with residents or pending invitations cannot be deleted.",
    deleteUnitWorking: "Deleting…",
    empty: "No units have been registered yet.",
    unit: "Unit",
    owner: "Owner",
    tenant: "Tenant",
    /** The role inside a sentence. German keeps its capital, so this is not derived. */
    ownerInline: "owner",
    tenantInline: "tenant",
    noTenant: "No tenant",
    noOwner: "No owner assigned",
    status: "Status",
    statusActive: "Active",
    statusInactive: "Inactive",
    weight: "Share of the vote",
    /** Weights are stored as quotas but read as percentages of the whole. */
    weightShare: "{value}%",
    weightShareLabel: "{value}% of the vote",
    /** Read out where a percentage would be when no weight is on record. */
    weightUnknownLabel: "Share of the vote not recorded",
    yourUnit: "Your unit",
    addUnit: "Add unit",
    addUnitTitle: "Add a unit",
    addUnitDescription:
      "A new unit starts empty. It takes part in no vote until an owner is assigned to it.",
    unitNumber: "Number",
    unitNumberPlaceholder: "3B",
    unitNumberHint: "How the building refers to it. Unique within the building.",
    unitName: "Name (optional)",
    unitNamePlaceholder: "Attic flat",
    addUnitConfirm: "Add unit",
    inviteOwner: "Invite owner",
    inviteTenant: "Invite tenant",
    removeOwner: "Remove owner",
    removeTenant: "Remove tenant",
    /** Next to the role, which already names who: the full text is read out. */
    inviteShort: "Invite",
    removeShort: "Remove",
    inviteTitle: "Invite a resident",
    inviteDescription:
      "They are sent nothing automatically. Agora creates a one-time link, and you pass it on yourself.",
    inviteEmail: "Email",
    inviteEmailPlaceholder: "resident@example.com",
    inviteConfirm: "Create invitation",
    assignedTitle: "Resident added",
    assignedWho:
      "{email} is now the {role} of unit {unit}. They already belong to this building, so there was nothing to send.",
    inviteCreatedTitle: "Invitation created",
    inviteCreatedFor: "For {email}, as {role} of this unit.",
    inviteExpires: "Expires {date}.",
    /** The link is the credential — say so plainly, it is not a formality. */
    inviteLinkWarning:
      "Anyone who opens this link joins the unit, whichever account they are signed into. Send it only to the person it is for. It is shown once.",
    inviteCopy: "Copy link",
    inviteCopied: "Copied",
    inviteDone: "Done",
    invitePending: "Invited",
    invitePendingHint: "{email} — waiting to accept",
    invitePendingElsewhere:
      "{email} already has an invitation to unit {unit} in this building. Withdraw it there, or wait until it is accepted.",
    inviteRevoke: "Withdraw",
    inviteRevokeTitle: "Withdraw this invitation",
    inviteRevokeDescription:
      "The link stops working. You can invite the same address again afterwards.",
    inviteRevokeConfirm: "Withdraw",
    removeTitle: "End this tenure",
    removeWho: "{who} stops holding this unit.",
    removeDescriptionOwner:
      "The unit becomes inactive until a new owner is assigned, and takes no part in votes meanwhile. Ballots already cast stay in the record.",
    removeDescriptionTenant:
      "The unit stays active and its owner votes on tenant motions again. Ballots already cast stay in the record.",
    removeConfirm: "Remove",
    manage: "Register",
    inactiveNotice:
      "This unit has no owner, so it takes part in no vote. Assigning an owner makes it active again.",
    detail: {
      participation: "Voting participation",
      participationEmpty: "This unit has not been on a roster yet.",
      participated: "Participated",
      didNotParticipate: "Did not participate",
      yourChoice: "Your unit voted {choice}",
      choicePrivate: "Individual vote choices are private to each unit.",
    },
  },

  notifications: {
    title: "Notifications",
    subtitle: "Everything your unit has been notified about.",
    empty: "No notifications yet.",
    markAllRead: "Mark all as read",
    unreadCount: "{count} unread",
    loadMore: "Load more",
    unread: "Unread",
    typeMotionPublished: "Motion published",
    typeVotingOpened: "Voting opened",
    typeVotingClosingSoon: "Closing soon",
    typeMotionResult: "Result",
    typeProposalArchived: "Proposal archived",
    typeUnitListChanged: "Unit list changed",
  },

  search: {
    title: "Search",
    resultsFor: "Results for “{query}”",
    empty: "No results. Try a clause number, a motion title or a resident's name.",
    prompt: "Type at least two characters in the search box above.",
    typeBylaw: "Bylaw",
    typeMotion: "Motion",
    typeResident: "Resident",
  },

  chat: {
    title: "Ask Agora",
    subtitle: "Ask a question about the bylaws or the building's history.",
    placeholder: "Can I drill at midnight?",
    send: "Ask",
    sending: "Thinking…",
    notImplementedBadge: "Preview",
    examplesTitle: "Try one of these",
    examples: [
      "Can I drill at midnight?",
      "What was the last decision about the courtyard?",
      "Is there a rule against storing bikes in the hallway?",
      "Who lives in unit 4A?",
    ],
    disclaimer:
      "Answers will cite the exact clause version or sealed motion they came from once the backend index is connected.",
  },

  organizationSettings: {
    title: "Organization settings",
    subtitle: "Settings of one building. Switching building shows that building's settings.",
    chooseBuilding: "Choose which building to open.",
    notFound: "That building is not available in this panel.",
    detailsTitle: "Details",
    name: "Name",
    address: "Address",
    addressHint: "Leave empty to remove it.",
    saved: "Saved.",
    savedNotShown: "Saved, but the new name could not be shown everywhere yet.",
    dangerTitle: "Danger zone",
    deleteHeading: "Delete this organization",
    deleteWarning:
      "Only an empty building can be deleted: one that never had residents, has no proposals or bylaw clauses, and no motion past draft. A building's history stays for the people who lived in it, so a building that has been used is kept. Deleting cannot be undone.",
    deleteBlockedResidents: "This building has residents, so it cannot be deleted.",
    deleteRefused:
      "This building cannot be deleted: it has or had residents, or it has proposals, bylaw clauses or motions past draft. Nothing was changed.",
    deleteAction: "Delete this organization",
    deleteDialogTitle: "Delete {name}?",
    deleteDialogBody:
      "Everyone in this building depends on it. To confirm, type the building's name.",
    deleteConfirmLabel: "Building name",
    deleteConfirm: "I understand, delete this organization",
    deleteWorking: "Sending…",
  },

  settings: {
    title: "Account settings",
    subtitle: "Your profile, security and data.",
    profile: "Profile",
    displayName: "Display name",
    firstName: "First name",
    lastName: "Last name",
    nameCannotBeEmptied: "A saved name can be changed, but not removed.",
    nameInvalid: "This name cannot be saved. Use at most 255 characters of plain text.",
    email: "Email",
    emailReadOnly: "Managed by your sign-in provider and cannot be changed here.",
    saved: "Profile updated.",
    savedNotShown: "Saved, but the new name may take a moment to show everywhere.",
    accessTitle: "Your access",
    joinHint: "Have an invitation code from a building's administrator? Enter it to join that building.",
    joinAction: "Enter a code",
    requestBuildingTitle: "Your own building",
    accessAdmin: "Administrator",
    accessNoUnit: "No unit held here",
    accessEmpty: "You do not belong to a building yet.",
    profileReadOnly: "Your name could not be loaded, so it cannot be changed right now.",
    notReported: "Not reported",
    security: "Security",
    changePassword: "Change password",
    twoFactor: "Two-factor authentication",
    twoFactorOn: "Enabled",
    twoFactorOff: "Disabled",
    twoFactorEnable: "Set up two-factor authentication",
    twoFactorDisable: "Disable two-factor authentication",
    dataTitle: "Your data",
    exportTitle: "Download your data",
    exportDescription:
      "A JSON file with what Agora holds about you: your profile, your memberships and their history, your building requests, the invitations you claimed, the motions you wrote and their status changes. It also lists your units' latest ballots, which a co-owner may have cast. It opens in any text editor.",
    exportButton: "Download my data",
    exportDone: "Your file is downloading.",
    exportEmail: "Agora also emails you that an export was made; the email holds none of your data.",
    exportFailed: "Your data could not be prepared. Try again in a moment.",
    deleteAccount: "Delete account",
    deleteDescription:
      "Deletion is irreversible. It removes your Core sign-in data and pseudonymizes the retained account record. Registering the same email later creates an unrelated account. This is not complete erasure of every related data store.",
    deleteErasedTitle: "Erased",
    deleteErased:
      "Email, display name, password hash, OAuth identifiers, two-factor secret, refresh sessions and current admin assignments.",
    deleteRetainedTitle: "Retained",
    deleteRetained:
      "Your pseudonymous account record, historical memberships and governance history remain. Under the pre-MVP policy, Core and VMS retain an erasure record and tombstone indefinitely to prevent identity restoration. Current memberships end. Frozen unit eligibility remains, and erasure itself does not change a unit's current ballot. VMS removes your roster identity asynchronously; an issued voting capability may work until that update or for at most 330 seconds from issuance. Unlinked invites and free text are not searched.",
    deleteConfirm: "Delete account",
    deleteTitle: "Delete your account?",
    deleteWarning:
      "Enter your password to permanently delete your account. This takes effect immediately and cannot be undone.",
    deletePassword: "Current password",
    deletePasswordRequired: "Enter your current password.",
    deleteWorking: "Deleting…",
    /* Signing in can prove the account is still there. Failing to says nothing: Core
       may be down, or the password wrong. So neither message reads deletion into it. */
    deleteRefused:
      "We could not delete your account with that password. If you are sure it is right, try signing in: if you can, your account is still there.",
    deleteOutcomeUnknown:
      "We could not confirm whether your account was deleted. Try signing in: if you can, it was not deleted. If you cannot, that alone does not tell you either way, so try again later.",
    backendPending: "This action needs the backend and is not available in this preview.",
  },

  admin: {
    subtitle: "What needs you, and what is running.",
    activeUnits: "Active units",
    inactiveUnits: "Inactive units",
    drafts: "Drafts",
    openProposals: "Open proposals",
    actionLog: "Recent administrator actions",
    actionLogEmpty: "No administrator actions recorded yet.",
    sealFailedTitle: "A motion failed to seal",
    sealFailedBody:
      "The tally is recomputable from the ballot record. Retry the seal to publish the result.",
    awaitingSealTitle: "Voting has closed without a recorded result",
    awaitingSealBody:
      "The ballot window is over. Seal the motion to compute the result and publish it to the building.",
    reviewMotion: "Review motion",
    inFlight: "On the ballot",
    inFlightEmpty: "Nothing is on the ballot right now.",
    /**
     * Says out loud what the screen does not show, so its absence reads as a
     * rule rather than as a missing feature.
     */
    privacyNote:
      "How a running vote is going is sealed until it closes — for administrators too. You will see the result when the motion is sealed.",
    proposalPressure: "What residents are pushing for",
    proposalPressureEmpty: "No open proposals in this building.",
    createMotionFrom: "Draft a motion from this",
  },

  errors: {
    requestFailedStatus: "Request failed with status {status}.",
    unreachable: "Could not reach the server. Check your connection.",
    generic: "Something went wrong while loading this page.",
    notFound: "Page not found",
    notFoundBody: "The page you were looking for does not exist or has moved.",
    goToDashboard: "Go to dashboard",
    unauthorized: "You do not have access to this page.",
    loadFailed: "Could not load this data.",
    unreadableResponse: "The answer from the server could not be read.",
    blockedByFilter:
      "The security filter refused this text. Remove any HTML tags, scripts or file paths, then try again. (HTTP 403)",
    crossSiteWrite: "This request did not come from an Agora page, so it was refused.",
  },
} as const;

/** Same keys as English, with any text as the value. */
type Widen<T> = T extends string
  ? string
  : T extends readonly string[]
    ? readonly string[]
    : { [K in keyof T]: Widen<T[K]> };

export type Dictionary = Widen<typeof en>;
