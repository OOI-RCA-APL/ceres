//! Native database access for Ceres entities.
//!
//! This crate owns the connection pools, query building, and row decoding that let entity
//! reads bypass Python entirely. Rows deserialize straight into the `ceres-entities`
//! structs, so a query result is held natively from the driver onward.
//!
//! Every backend sits behind one trait in the private `backend` module, so the store and
//! the writer are written once against a database rather than three times against three
//! of them.

mod aggregate;
mod backend;
mod backlog;
mod binder;
mod condition;
mod credentials;
pub mod describe;
mod dynamic;
mod entities;
mod filter;
mod load;
pub mod migrations;
mod path;
mod records;
mod selector;
mod set;
mod store;
mod turso;
mod writer;

pub use backend::Writing;
pub use backlog::{
    Backlog, BacklogClass, BacklogHead, BacklogLimits, BacklogPlace, BacklogPush, BacklogStatus,
    CHUNK_RECORDS,
};
pub use ceres_entities::OperationKind;
pub use condition::Condition;
pub use credentials::{
    Argon2Params, Credentials, Hashing, SPECIAL_USE_DOMAINS, normalize_email, verify_argon2,
    verify_bcrypt,
};
pub use dynamic::{Cell, Row, Table};
pub use entities::EntityTable;
pub use filter::{
    Arity, EntityFilter, Filter, FilterKey, RecordFilter, Refusal, Role, SqlDialect, Tabled, Window,
};
pub use load::{Conflict, LoadFormat, batches, build, build_entity, entity_batches, read};
pub use records::RecordTable;
pub use sea_query::Value as BindValue;
pub use set::insert_compiled;
pub use store::{
    Error, GateUser, Parameter, RecordStore, StoredUserVariable, TableSize, UserVariableWrite,
};
pub use writer::RecordWriter;
