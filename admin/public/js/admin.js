$.ajaxSetup({ headers: { 'X-CSRF-Token': $('meta[name="csrf-token"]').attr('content') } });
$(document).ajaxError(function (event, xhr) {
  if (xhr.status === 401) window.location.href = '/login';
});

$(function () {
  var $health_list = $('#health_list');
  if (!$health_list.length) return;

  function render_health(body) {
    var checks = (body && body.data && body.data.checks) || {};
    var names = Object.keys(checks);
    $health_list.empty();
    if (!names.length) {
      $health_list.append($('<li>').text('No checks reported.'));
      return;
    }
    names.forEach(function (name) {
      var check = checks[name];
      var ok = check.ok;
      var label = ok ? '✓ OK' : '✗ Not ready';
      if (check.detail) label += ' (' + check.detail + ')';
      $health_list.append(
        $('<li>')
          .addClass(ok ? 'origin-status-ok' : 'origin-status-bad')
          .append($('<strong>').text(name + ': '))
          .append(document.createTextNode(label))
      );
    });
  }

  $.ajax({ url: '/health/ready', dataType: 'json' })
    .done(render_health)
    .fail(function (xhr) { render_health(xhr.responseJSON); });
});

$(document).on('submit', 'form.js_ajax_form', function (event) {
  event.preventDefault();
  var $form = $(this);
  if ($form.hasClass('js_price_form') && !$form.data('confirmed')) {
    var $list = $('#price_confirm_modal .js_confirm_list').empty();
    $form.find('.js_price_input').each(function () {
      var value = String($(this).val()).trim();
      $list.append($('<li>').text($(this).data('label') + ': ' + $($(this).data('current')).val() + ' → ' + (value ? '$' + value : 'unchanged')));
    });
    var when = $form.find('[name="effective_from"]').val();
    $list.append($('<li>').text('Effective: ' + (when ? when.replace('T', ' ') + ' (immediately if not in the future)' : 'immediately')));
    bootstrap.Modal.getOrCreateInstance(document.getElementById('price_confirm_modal')).show();
    return;
  }
  $form.data('confirmed', false);
  var data = {};
  $form.find('input[name], select[name], textarea[name]').each(function () {
    if (this.name === '_csrf') return;
    if (this.type === 'checkbox' && $(this).data('list')) {
      data[this.name] = data[this.name] || [];
      if (this.checked) data[this.name].push(this.value);
    } else if (this.type === 'checkbox') {
      data[this.name] = this.checked;
    } else {
      data[this.name] = $(this).val();
    }
  });

  var $alert = $form.find('.form_alert').addClass('d-none').text('');
  $form.find('.is-invalid').removeClass('is-invalid');
  $form.find('.invalid-feedback').text('');
  var $submit = $form.find('[type="submit"]').prop('disabled', true);

  $.ajax({ url: $form.data('url'), method: 'POST', contentType: 'application/json', data: JSON.stringify(data), dataType: 'json' })
    .done(function () {
      if ($form.data('redirect')) window.location.href = $form.data('redirect');
      else window.location.reload();
    })
    .fail(function (xhr) {
      var error = (xhr.responseJSON && xhr.responseJSON.error) || { message: 'Something went wrong. Please try again.' };
      $alert.removeClass('d-none').text(error.message);
      $.each(error.fields || {}, function (name, message) {
        if (name === 'menu_ids') return $form.find('.js_menu_ids_error').text(message);
        $form.find('[name="' + name + '"]').addClass('is-invalid').siblings('.invalid-feedback').text(message);
      });
    })
    .always(function () { $submit.prop('disabled', false); });
});

$(document).on('click', '.js_post_action', function () {
  var $button = $(this);
  var data = { id: $button.data('id') };
  data[$button.data('field')] = String($button.data('value'));
  $.ajax({ url: $button.data('url'), method: 'POST', contentType: 'application/json', data: JSON.stringify(data), dataType: 'json' })
    .done(function () { window.location.reload(); })
    .fail(function (xhr) {
      var error = (xhr.responseJSON && xhr.responseJSON.error) || { message: 'Something went wrong. Please try again.' };
      $('#page_alert').removeClass('d-none alert-success').addClass('alert-danger').text(error.message);
    });
});

$(document).on('change', '#admin_type', function () {
  $('#permission_section').toggleClass('d-none', $(this).val() !== '1');
});

$(document).on('change', '.js_select_all', function () {
  $(this).closest('.js_permission_group').find('input[name="menu_ids"]').prop('checked', this.checked);
});

$(document).on('change', '#menu_type', function () {
  $('#parent_menu_field').prop('hidden', $(this).val() !== 'child');
});

$(document).on('click', '.js_reset_password', function () {
  var $modal = $('#password_modal');
  $modal.find('[name="id"]').val($(this).data('id'));
  $modal.find('[name="password"]').val('');
  $modal.find('.js_admin_name').text($(this).data('name'));
  bootstrap.Modal.getOrCreateInstance($modal[0]).show();
});

$(document).on('click', '.js_view_permissions', function () {
  var $modal = $('#permissions_modal');
  var ids = String($(this).data('ids') || '').split(',').filter(Boolean);
  var $list = $modal.find('.js_permission_list').empty().append($('<li>').text('Loading…'));
  $modal.find('.js_admin_name').text($(this).data('name'));
  bootstrap.Modal.getOrCreateInstance($modal[0]).show();
  $.ajax({ url: '/get_menu_by_ids', method: 'POST', contentType: 'application/json', data: JSON.stringify({ ids: ids }), dataType: 'json' })
    .done(function (body) {
      $list.empty();
      if (!body.data.menus.length) $list.append($('<li>').text('No menus assigned.'));
      body.data.menus.forEach(function (menu) {
        var label = menu.title + (menu.url ? ' (' + menu.url + ')' : '') + (menu.is_hidden ? ' · additional' : '') + (menu.status === 0 ? ' · inactive' : '');
        $list.append($('<li>').text(label));
      });
    })
    .fail(function () { $list.empty().append($('<li>').text('Could not load permissions.')); });
});

$(document).on('click', '.js_theme_toggle', function () {
  var theme = document.documentElement.getAttribute('data-bs-theme') === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-bs-theme', theme);
  try { localStorage.setItem('origin_admin_theme', theme); } catch { return; }
});

$(document).on('click', '.js_sidebar_toggle', function () {
  if (window.matchMedia('(min-width: 992px)').matches) {
    var collapsed = document.documentElement.classList.toggle('origin-sidebar-collapsed');
    try { localStorage.setItem('origin_admin_sidebar', collapsed ? 'collapsed' : 'open'); } catch { return; }
  } else {
    bootstrap.Offcanvas.getOrCreateInstance(document.getElementById('origin_sidebar')).toggle();
  }
});

$(document).on('change', '#unit_type', function () {
  var count = $(this).val() === 'COUNT';
  $('#base_unit').val(count ? 'piece' : 'gram');
  $('#allow_decimal').prop('disabled', count);
  if (count) $('#allow_decimal').prop('checked', false);
});

$(document).on('change', '#selling_unit_id', function () {
  $('.js_base_label').text($(this).find('option:selected').data('base') || 'base units');
  $('.js_qty_input').trigger('input');
});

$(document).on('click', '.js_price_confirm', function () {
  bootstrap.Modal.getOrCreateInstance(document.getElementById('price_confirm_modal')).hide();
  $('form.js_price_form').data('confirmed', true).trigger('submit');
});

$(document).on('input', '.js_price_input', function () {
  var $input = $(this);
  var current = Number($($input.data('current')).data('cents'));
  var value = String($input.val()).trim();
  var text = '—';
  if (current > 0 && /^\d+(\.\d{1,2})?$/.test(value) && Number(value) > 0) {
    var change = ((Math.round(Number(value) * 100) - current) / current) * 100;
    text = (change > 0 ? '+' : '') + change.toFixed(2) + '%';
  }
  $('.js_change_' + ($input.attr('id') === 'retail_price' ? 'RETAIL' : 'WHOLESALE')).text(text);
});

$(document).on('input', '.js_qty_input', function () {
  var factor = Number($('#selling_unit_id option:selected').data('factor'));
  var code = $('#selling_unit_id option:selected').data('code');
  var qty = Number($(this).val());
  $(this).siblings('.form-text').text(factor && qty > 0 ? '= ' + Number((qty / factor).toFixed(3)) + ' ' + code : '');
});
