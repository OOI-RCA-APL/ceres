//! `ceres users reset`, which issues a password reset and prints the link that sets a new
//! password.

use clap::{Arg, ArgMatches, Command};
use serde::Deserialize;
use uuid::Uuid;

use crate::client::{Client, parse};
use crate::commands::console::console_url;
use crate::error::{Result, fail};
use crate::output::Output;
use crate::project::Project;

/// The `reset` verb of the users group.
pub(crate) fn command() -> Command {
    Command::new("reset")
        .about(
            "Issue a password reset for a user, printing its single-use link and mailing it \
             when the engine sends mail. A reset the user holds is replaced.",
        )
        .arg(
            Arg::new("username")
                .required(true)
                .value_name("USERNAME")
                .help("The user whose password the link sets."),
        )
        .after_help("Examples:\n  ceres users reset ada")
}

/// The user a reset belongs to, as far as the request needs.
#[derive(Deserialize)]
struct ResetUser {
    id: Uuid,
}

/// What issuing a reset answers, its token shown only here.
#[derive(Deserialize)]
struct IssuedReset {
    token: String,
}

/// Issue the reset the arguments ask for and print its link.
pub(crate) fn run(project: &Project, output: &Output, arguments: &ArgMatches) -> Result<()> {
    let username = arguments
        .get_one::<String>("username")
        .expect("the username is required");

    let client = Client::connect(project)?;
    let condition = format!("username = {username}");
    let users: Vec<ResetUser> = parse(&client.get("users", &[("where", &condition)])?)?;
    let Some(user) = users.first() else {
        fail!("No user is named {username:?}.");
    };

    let issued: IssuedReset =
        parse(&client.post(&format!("users/{}/reset", user.id), &[], None)?)?;
    let url = console_url(&project.load_meta()?)?;
    output.put(format!("{url}/login?reset={}", issued.token));
    Ok(())
}
