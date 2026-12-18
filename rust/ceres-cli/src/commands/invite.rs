//! `ceres users invite`, which creates a user without a password and prints the link that
//! lets them set one.

use clap::{Arg, ArgAction, ArgMatches, Command};
use serde::Deserialize;
use serde_json::json;
use uuid::Uuid;

use crate::client::{Client, parse};
use crate::commands::console::console_url;
use crate::error::{Result, fail};
use crate::output::Output;
use crate::project::Project;

/// The `invite` verb of the users group.
pub(crate) fn command() -> Command {
    Command::new("invite")
        .about(
            "Invite a user to set their own password, printing their single-use link. A user \
             that exists gets a new link in place of their old one.",
        )
        .arg(
            Arg::new("username")
                .required(true)
                .value_name("USERNAME")
                .help("The invited user's username, which they can change after accepting."),
        )
        .arg(
            Arg::new("email")
                .long("email")
                .value_name("EMAIL")
                .help("The new user's email address. Required unless the user exists."),
        )
        .arg(
            Arg::new("admin")
                .long("admin")
                .action(ArgAction::SetTrue)
                .help("Make the new user an administrator."),
        )
        .after_help(
            "Examples:\n  ceres users invite ada --email ada@example.com\n  ceres users invite ada",
        )
}

/// The user an invite belongs to, as far as the link needs.
#[derive(Deserialize)]
struct InvitedUser {
    id: Uuid,
}

/// What issuing an invite answers, its token shown only here.
#[derive(Deserialize)]
struct IssuedInvite {
    token: String,
}

/// Issue the invite the arguments ask for and print its link.
pub(crate) fn run(project: &Project, output: &Output, arguments: &ArgMatches) -> Result<()> {
    let username = arguments
        .get_one::<String>("username")
        .expect("the username is required");
    let email = arguments.get_one::<String>("email");
    let admin = arguments.get_flag("admin");

    let client = Client::connect(project)?;
    let condition = format!("username = {username}");
    let existing: Vec<InvitedUser> = parse(&client.get("users", &[("where", &condition)])?)?;
    let answer = match (existing.first(), email) {
        (Some(user), _) => client.post(&format!("users/{}/invite", user.id), &[], None)?,
        (None, Some(email)) => client.post(
            "users/invite",
            &[],
            Some(&json!({"username": username, "email": email, "admin": admin})),
        )?,
        (None, None) => fail!("No user is named {username:?}. Give `--email` to create them."),
    };

    let issued: IssuedInvite = parse(&answer)?;
    let url = console_url(&project.load_meta()?)?;
    output.put(format!("{url}/login?invite={}", issued.token));
    Ok(())
}
