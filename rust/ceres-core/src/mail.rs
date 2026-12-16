//! The Python face of the mail server the engine sends account mail through.

use std::sync::Arc;

use pyo3::exceptions::PyConnectionError;
use pyo3::prelude::*;
use pyo3_stub_gen::derive::{gen_stub_pyclass, gen_stub_pymethods};

use crate::interop::to_value_error;

/// A connection to the mail server `email` configures, opened per mail.
#[gen_stub_pyclass]
#[pyclass(module = "ceres.__internal__.core", frozen)]
pub struct Mailer {
    mailer: Arc<ceres_server::Mailer>,
}

#[gen_stub_pymethods]
#[pymethods]
impl Mailer {
    /// Prepare a mailer for `email` without connecting yet. Raises `ValueError` when the
    /// host name cannot be used.
    #[new]
    fn new(email: &crate::EmailConfig) -> PyResult<Self> {
        let mailer = ceres_server::Mailer::new(&email.inner).map_err(to_value_error)?;
        Ok(Self {
            mailer: Arc::new(mailer),
        })
    }

    /// Connect to the mail server and sign in without sending anything.
    ///
    /// Raises `ConnectionError` with the mail server's answer when it cannot be reached or
    /// refuses the sign-in.
    #[gen_stub(override_return_type(type_repr = "typing.Awaitable[None]", imports = ("typing")))]
    fn test<'py>(&self, py: Python<'py>) -> PyResult<Bound<'py, PyAny>> {
        let mailer = Arc::clone(&self.mailer);
        pyo3_async_runtimes::tokio::future_into_py(py, async move {
            mailer.test().await.map_err(PyConnectionError::new_err)
        })
    }

    /// Send a plain text mail to `recipient`, an address or `Name <address>`.
    ///
    /// Raises `ValueError` when `recipient` is no mail address and `ConnectionError` when the
    /// mail server refuses the mail.
    #[gen_stub(override_return_type(type_repr = "typing.Awaitable[None]", imports = ("typing")))]
    fn send<'py>(
        &self,
        py: Python<'py>,
        recipient: &str,
        subject: String,
        body: String,
    ) -> PyResult<Bound<'py, PyAny>> {
        let recipient = recipient.parse().map_err(to_value_error)?;
        let mailer = Arc::clone(&self.mailer);
        pyo3_async_runtimes::tokio::future_into_py(py, async move {
            mailer
                .send(recipient, &subject, body)
                .await
                .map_err(PyConnectionError::new_err)
        })
    }
}
